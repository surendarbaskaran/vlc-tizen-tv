#!/usr/bin/env python3
"""
Zero-Lag Companion LAN Media Server for VLC Tizen TV
Serves any local folder of MKV / MP4 / AVI / MP3 / SRT files over HTTP Range (206)
with CORS enabled and auto-generates an M3U playlist at /playlist.m3u.

Usage:
    python3 lan-media-server.py /path/to/movies [port]
"""
import os
import re
import socket
import sys
import urllib.parse
from http.server import HTTPServer, SimpleHTTPRequestHandler
from socketserver import ThreadingMixIn

MEDIA_EXTS = {
    '.mkv', '.mp4', '.m4v', '.avi', '.mov', '.ts', '.m2ts', '.webm',
    '.mpg', '.mpeg', '.mp3', '.flac', '.wav', '.aac', '.m4a'
}


def get_lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(('8.8.8.8', 80))
        return s.getsockname()[0]
    except Exception:
        return '127.0.0.1'
    finally:
        s.close()


class ThreadedHTTPServer(ThreadingMixIn, HTTPServer):
    daemon_threads = True


class RangeMediaHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Range, Content-Type')
        self.send_header('Accept-Ranges', 'bytes')
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == '/playlist.m3u':
            self.serve_m3u()
            return

        path = self.translate_path(self.path)
        if not os.path.isfile(path):
            super().do_GET()
            return

        file_size = os.path.getsize(path)
        range_header = self.headers.get('Range')
        start, end = 0, file_size - 1
        status = 200

        if range_header:
            m = re.match(r'bytes=(\d+)-(\d*)', range_header)
            if m:
                start = int(m.group(1))
                if m.group(2):
                    end = min(int(m.group(2)), file_size - 1)
                if start < file_size:
                    status = 206

        length = end - start + 1
        ctype = self.guess_type(path)
        if path.lower().endswith('.mkv'):
            ctype = 'video/x-matroska'
        elif path.lower().endswith('.srt'):
            ctype = 'text/plain; charset=utf-8'

        self.send_response(status)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(length))
        if status == 206:
            self.send_header('Content-Range', f'bytes {start}-{end}/{file_size}')
        self.end_headers()

        with open(path, 'rb') as f:
            f.seek(start)
            remaining = length
            chunk_size = 256 * 1024
            while remaining > 0:
                data = f.read(min(chunk_size, remaining))
                if not data:
                    break
                try:
                    self.wfile.write(data)
                except (BrokenPipeError, ConnectionResetError):
                    break
                remaining -= len(data)

    def serve_m3u(self):
        host = self.headers.get('Host') or f'{get_lan_ip()}:{self.server.server_port}'
        root_dir = os.getcwd()
        lines = ['#EXTM3U']
        for dirpath, dirnames, filenames in os.walk(root_dir):
            dirnames.sort()
            for fname in sorted(filenames):
                ext = os.path.splitext(fname)[1].lower()
                if ext in MEDIA_EXTS:
                    full = os.path.join(dirpath, fname)
                    rel = os.path.relpath(full, root_dir).replace(os.sep, '/')
                    group = os.path.dirname(rel) or 'LAN Media'
                    quoted = '/'.join(urllib.parse.quote(seg) for seg in rel.split('/'))
                    lines.append(f'#EXTINF:-1 group-title="{group}",{fname}')
                    lines.append(f'http://{host}/{quoted}')
        payload = ('\n'.join(lines) + '\n').encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'audio/x-mpegurl; charset=utf-8')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


def main():
    folder = sys.argv[1] if len(sys.argv) > 1 else '.'
    port = int(sys.argv[2]) if len(sys.argv) > 2 else 8765
    os.chdir(os.path.abspath(folder))
    ip = get_lan_ip()
    print(f'Serving {os.getcwd()}')
    print(f'Enter this M3U URL in VLC TV on your Samsung TV:')
    print(f'  http://{ip}:{port}/playlist.m3u')
    server = ThreadedHTTPServer(('0.0.0.0', port), RangeMediaHandler)
    server.serve_forever()


if __name__ == '__main__':
    main()
