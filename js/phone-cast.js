/**
 * VLC Tizen TV - Zero-Config Phone Cast Receiver (URL Cast + LAN WebRTC Stream + Wi-Fi File Beam)
 * Allows Android & iPhone browsers to pair via QR code / 6-digit code and cast:
 *  1. Online streams & LAN URLs (MP4, MKV, HLS .m3u8, DASH .mpd, IPTV M3U) -> Hardware AVPlay / HTML5
 *  2. Local video/audio files stored on the phone via LAN WebRTC live stream (captureStream)
 *  3. Original-quality local phone files via LAN WebRTC DataChannel binary beam (iPhone & Android)
 *  4. Subtitles (.srt / .vtt) & full two-way touchscreen remote control
 */
(function (global) {
    'use strict';

    var ROOM_STORAGE_KEY = 'vlc_tizen_cast_room_v1';
    var CAST_PAGE_BASE = 'https://surendarbaskaran.github.io/vlc-tizen-tv/cast/';

    var BROKERS = [
        'wss://broker.hivemq.com:8884/mqtt',
        'wss://broker.emqx.io:8084/mqtt',
        'wss://test.mosquitto.org:8081/mqtt'
    ];

    var ICE_CONFIG = {
        iceServers: [
            { urls: 'stun:stun.l.google.com:19302' },
            { urls: 'stun:stun1.l.google.com:19302' }
        ]
    };

    /* ---------------- UTF-8 & MQTT 3.1.1 Binary Helpers ---------------- */
    function strToUtf8(str) {
        if (typeof TextEncoder !== 'undefined') {
            return new TextEncoder().encode(str);
        }
        var out = [];
        for (var i = 0; i < str.length; i++) {
            var c = str.charCodeAt(i);
            if (c < 0x80) out.push(c);
            else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
            else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
                var c2 = str.charCodeAt(++i);
                var cp = 0x10000 + (((c & 0x3ff) << 10) | (c2 & 0x3ff));
                out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
            } else {
                out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
            }
        }
        return new Uint8Array(out);
    }

    function utf8ToStr(bytes) {
        if (typeof TextDecoder !== 'undefined') {
            return new TextDecoder('utf-8').decode(bytes);
        }
        var out = '', i = 0, len = bytes.length;
        while (i < len) {
            var b0 = bytes[i++];
            if (b0 < 0x80) out += String.fromCharCode(b0);
            else if ((b0 & 0xe0) === 0xc0) out += String.fromCharCode(((b0 & 0x1f) << 6) | (bytes[i++] & 0x3f));
            else if ((b0 & 0xf0) === 0xe0) {
                var b1 = bytes[i++], b2 = bytes[i++];
                out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
            } else {
                i += 3;
            }
        }
        return out;
    }

    function encodeVarLen(len) {
        var bytes = [];
        do {
            var enc = len % 128;
            len = Math.floor(len / 128);
            if (len > 0) enc |= 0x80;
            bytes.push(enc);
        } while (len > 0);
        return bytes;
    }

    function buildMqttConnect(clientId) {
        var idBytes = strToUtf8(clientId);
        var vh = [0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, 0x04, 0x02, 0x00, 0x3c];
        var remLen = vh.length + 2 + idBytes.length;
        var rl = encodeVarLen(remLen);
        var pkt = new Uint8Array(1 + rl.length + remLen);
        var p = 0;
        pkt[p++] = 0x10;
        for (var i = 0; i < rl.length; i++) pkt[p++] = rl[i];
        for (var j = 0; j < vh.length; j++) pkt[p++] = vh[j];
        pkt[p++] = (idBytes.length >> 8) & 0xff;
        pkt[p++] = idBytes.length & 0xff;
        pkt.set(idBytes, p);
        return pkt;
    }

    function buildMqttSubscribe(topic, packetId) {
        var tBytes = strToUtf8(topic);
        var remLen = 2 + 2 + tBytes.length + 1;
        var rl = encodeVarLen(remLen);
        var pkt = new Uint8Array(1 + rl.length + remLen);
        var p = 0;
        pkt[p++] = 0x82;
        for (var i = 0; i < rl.length; i++) pkt[p++] = rl[i];
        pkt[p++] = (packetId >> 8) & 0xff;
        pkt[p++] = packetId & 0xff;
        pkt[p++] = (tBytes.length >> 8) & 0xff;
        pkt[p++] = tBytes.length & 0xff;
        pkt.set(tBytes, p);
        p += tBytes.length;
        pkt[p] = 0x00; // QoS 0
        return pkt;
    }

    function buildMqttPublish(topic, jsonStr) {
        var tBytes = strToUtf8(topic);
        var mBytes = strToUtf8(jsonStr);
        var remLen = 2 + tBytes.length + mBytes.length;
        var rl = encodeVarLen(remLen);
        var pkt = new Uint8Array(1 + rl.length + remLen);
        var p = 0;
        pkt[p++] = 0x30; // PUBLISH QoS 0
        for (var i = 0; i < rl.length; i++) pkt[p++] = rl[i];
        pkt[p++] = (tBytes.length >> 8) & 0xff;
        pkt[p++] = tBytes.length & 0xff;
        pkt.set(tBytes, p);
        p += tBytes.length;
        pkt.set(mBytes, p);
        return pkt;
    }

    /* ---------------- PhoneCast Controller ---------------- */
    function generateRoomCode() {
        var n = Math.floor(100000 + Math.random() * 900000);
        return String(n);
    }

    function PhoneCast(callbacks) {
        this.callbacks = callbacks || {};
        this.roomCode = this._loadOrCreateRoom();
        this.brokerIdx = 0;
        this.ws = null;
        this.rxBuffer = new Uint8Array(0);
        this.connected = false;
        this.pairedPhoneName = '';
        this.pingTimer = null;
        this.reconnectTimer = null;
        this.destroyed = false;

        // WebRTC state
        this.pc = null;
        this.pendingIce = [];
        this.beamChunks = [];
        this.beamMeta = null;
        this.beamReceivedBytes = 0;
        this.activeBlobUrl = null;
    }

    PhoneCast.prototype._loadOrCreateRoom = function () {
        try {
            var saved = global.localStorage.getItem(ROOM_STORAGE_KEY);
            if (saved && /^\d{6}$/.test(saved)) return saved;
        } catch (e) {}
        var code = generateRoomCode();
        try { global.localStorage.setItem(ROOM_STORAGE_KEY, code); } catch (e) {}
        return code;
    };

    PhoneCast.prototype.getFormattedCode = function () {
        return this.roomCode.slice(0, 3) + '-' + this.roomCode.slice(3);
    };

    PhoneCast.prototype.getPairUrl = function () {
        return CAST_PAGE_BASE + '?r=' + this.roomCode;
    };

    PhoneCast.prototype.regenerateRoom = function () {
        this.roomCode = generateRoomCode();
        try { global.localStorage.setItem(ROOM_STORAGE_KEY, this.roomCode); } catch (e) {}
        this.pairedPhoneName = '';
        this._closePeer();
        this._reconnectNow();
        return this.roomCode;
    };

    PhoneCast.prototype._topicToTv = function () {
        return 'vlctizentv/v1/' + this.roomCode + '/to_tv';
    };

    PhoneCast.prototype._topicToPhone = function () {
        return 'vlctizentv/v1/' + this.roomCode + '/to_phone';
    };

    PhoneCast.prototype.start = function () {
        this.destroyed = false;
        this._connectBroker();
    };

    PhoneCast.prototype.destroy = function () {
        this.destroyed = true;
        if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
        if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
        this._closePeer();
        this._revokeBlob();
        if (this.ws) {
            try { this.ws.close(); } catch (e) {}
            this.ws = null;
        }
    };

    PhoneCast.prototype._revokeBlob = function () {
        if (this.activeBlobUrl) {
            try { global.URL.revokeObjectURL(this.activeBlobUrl); } catch (e) {}
            this.activeBlobUrl = null;
        }
    };

    PhoneCast.prototype._reconnectNow = function () {
        if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
        if (this.ws) {
            try {
                this.ws.onclose = null;
                this.ws.onerror = null;
                this.ws.close();
            } catch (e) {}
            this.ws = null;
        }
        this.connected = false;
        this._connectBroker();
    };

    PhoneCast.prototype._scheduleReconnect = function () {
        if (this.destroyed || this.reconnectTimer) return;
        var self = this;
        this.brokerIdx = (this.brokerIdx + 1) % BROKERS.length;
        this.reconnectTimer = setTimeout(function () {
            self.reconnectTimer = null;
            self._connectBroker();
        }, 1800);
    };

    PhoneCast.prototype._emitStatus = function (statusText, isReady, phoneName) {
        if (typeof this.callbacks.onStatus === 'function') {
            this.callbacks.onStatus({
                statusText: statusText,
                ready: !!isReady,
                phoneName: phoneName || this.pairedPhoneName || '',
                roomCode: this.roomCode,
                formattedCode: this.getFormattedCode(),
                pairUrl: this.getPairUrl()
            });
        }
    };

    PhoneCast.prototype._connectBroker = function () {
        if (this.destroyed || typeof global.WebSocket === 'undefined') return;
        var self = this;
        var url = BROKERS[this.brokerIdx];
        this.rxBuffer = new Uint8Array(0);
        this._emitStatus('Connecting cast relay...', false);

        var ws;
        try {
            ws = new global.WebSocket(url, 'mqtt');
            ws.binaryType = 'arraybuffer';
        } catch (e) {
            this._scheduleReconnect();
            return;
        }
        this.ws = ws;

        var connTimeout = setTimeout(function () {
            if (!self.connected && self.ws === ws) {
                try { ws.close(); } catch (e) {}
            }
        }, 5500);

        ws.onopen = function () {
            var cid = 'vlctv_' + self.roomCode + '_' + Math.random().toString(36).slice(2, 7);
            try { ws.send(buildMqttConnect(cid)); } catch (e) {}
        };

        ws.onmessage = function (ev) {
            var chunk = new Uint8Array(ev.data);
            var merged = new Uint8Array(self.rxBuffer.length + chunk.length);
            merged.set(self.rxBuffer, 0);
            merged.set(chunk, self.rxBuffer.length);
            self.rxBuffer = self._parsePackets(merged, ws, connTimeout);
        };

        ws.onerror = function () {
            clearTimeout(connTimeout);
        };

        ws.onclose = function () {
            clearTimeout(connTimeout);
            self.connected = false;
            if (self.pingTimer) { clearInterval(self.pingTimer); self.pingTimer = null; }
            if (!self.destroyed) {
                self._emitStatus('Reconnecting cast relay...', false);
                self._scheduleReconnect();
            }
        };
    };

    PhoneCast.prototype._parsePackets = function (buf, ws, connTimeout) {
        var self = this;
        var offset = 0;
        while (offset < buf.length) {
            var header = buf[offset];
            var mult = 1, remLen = 0, idx = offset + 1, byteVal;
            var completeLen = false;
            while (idx < buf.length) {
                byteVal = buf[idx++];
                remLen += (byteVal & 0x7f) * mult;
                if ((byteVal & 0x80) === 0) {
                    completeLen = true;
                    break;
                }
                mult *= 128;
            }
            if (!completeLen || idx + remLen > buf.length) break;

            var pktType = header >> 4;
            if (pktType === 2) {
                // CONNACK
                clearTimeout(connTimeout);
                this.connected = true;
                try { ws.send(buildMqttSubscribe(this._topicToTv(), 1)); } catch (e) {}
                this._emitStatus('Ready — Scan QR or open link on Phone', true);
                this.sendToPhone({
                    type: 'HELLO_TV',
                    model: (global.TizenBridge && global.TizenBridge.modelCode) || 'Samsung Tizen TV',
                    webrtc: typeof global.RTCPeerConnection !== 'undefined'
                });
                if (this.pingTimer) clearInterval(this.pingTimer);
                this.pingTimer = setInterval(function () {
                    if (self.connected && self.ws) {
                        try { self.ws.send(new Uint8Array([0xc0, 0x00])); } catch (e) {}
                    }
                }, 25000);
            } else if (pktType === 3) {
                // PUBLISH
                var tLen = (buf[idx] << 8) | buf[idx + 1];
                var pStart = idx + 2 + tLen;
                var qos = (header >> 1) & 0x03;
                if (qos > 0) pStart += 2;
                var pEnd = idx + remLen;
                if (pEnd >= pStart) {
                    var jsonText = utf8ToStr(buf.subarray(pStart, pEnd));
                    this._handleIncomingJson(jsonText);
                }
            }
            offset = idx + remLen;
        }
        return buf.subarray(offset);
    };

    PhoneCast.prototype.sendToPhone = function (obj) {
        if (!this.connected || !this.ws) return;
        try {
            var pkt = buildMqttPublish(this._topicToPhone(), JSON.stringify(obj));
            this.ws.send(pkt);
        } catch (e) {}
    };

    PhoneCast.prototype.reportPlaybackState = function (stateObj) {
        if (!this.connected || !this.pairedPhoneName) return;
        this.sendToPhone({
            type: 'TV_STATE',
            state: stateObj.state,
            title: stateObj.title || '',
            currentTimeMs: stateObj.currentTimeMs || 0,
            durationMs: stateObj.durationMs || 0,
            speed: stateObj.speed || '1.0x'
        });
    };

    PhoneCast.prototype._handleIncomingJson = function (raw) {
        var msg;
        try { msg = JSON.parse(raw); } catch (e) { return; }
        if (!msg || !msg.type) return;

        switch (msg.type) {
            case 'HELLO_PHONE':
                this.pairedPhoneName = msg.device || 'Mobile Phone';
                this._emitStatus('Connected: ' + this.pairedPhoneName, true, this.pairedPhoneName);
                this.sendToPhone({
                    type: 'HELLO_TV',
                    model: (global.TizenBridge && global.TizenBridge.modelCode) || 'Samsung Tizen TV',
                    webrtc: typeof global.RTCPeerConnection !== 'undefined'
                });
                if (typeof this.callbacks.onPhonePaired === 'function') {
                    this.callbacks.onPhonePaired(this.pairedPhoneName);
                }
                break;

            case 'CAST_URL':
                this._closePeer();
                if (typeof this.callbacks.onCastUrl === 'function') {
                    this.callbacks.onCastUrl({
                        url: msg.url,
                        title: msg.title || 'Cast from Phone',
                        subtitleText: msg.subtitleText || '',
                        subtitleUrl: msg.subtitleUrl || ''
                    });
                }
                break;

            case 'CAST_M3U':
                if (typeof this.callbacks.onCastM3u === 'function') {
                    this.callbacks.onCastM3u(msg.content || '', msg.title || 'Phone M3U');
                }
                break;

            case 'CAST_SUBTITLE':
                if (typeof this.callbacks.onCastSubtitle === 'function') {
                    this.callbacks.onCastSubtitle(msg.content || '', msg.label || 'Phone SRT');
                }
                break;

            case 'REQ_STATE':
                if (typeof this.callbacks.onRequestState === 'function') {
                    this.callbacks.onRequestState();
                }
                break;

            case 'REMOTE_CMD':
                if (typeof this.callbacks.onRemoteCmd === 'function') {
                    this.callbacks.onRemoteCmd(msg.cmd, msg.value);
                }
                break;

            case 'WEBRTC_OFFER':
                this._acceptWebRtcOffer(msg);
                break;

            case 'WEBRTC_ICE':
                this._addIceCandidate(msg.candidate);
                break;

            case 'WEBRTC_STOP':
                this._closePeer();
                if (typeof this.callbacks.onRemoteCmd === 'function') {
                    this.callbacks.onRemoteCmd('STOP');
                }
                break;
        }
    };

    /* ---------------- WebRTC Local Wi-Fi MediaStream & File Beam Receiver ---------------- */
    PhoneCast.prototype._closePeer = function () {
        this.pendingIce = [];
        this.beamChunks = [];
        this.beamMeta = null;
        this.beamReceivedBytes = 0;
        this.lastAckPct = -1;
        this.hasLiveTrack = false;
        if (this.closeTimer) {
            clearTimeout(this.closeTimer);
            this.closeTimer = null;
        }
        if (this.pc) {
            try {
                this.pc.oniceconnectionstatechange = null;
                this.pc.onconnectionstatechange = null;
                this.pc.close();
            } catch (e) {}
            this.pc = null;
        }
    };

    PhoneCast.prototype._acceptWebRtcOffer = function (msg) {
        var self = this;
        var PeerConn = global.RTCPeerConnection || global.webkitRTCPeerConnection;
        if (!PeerConn) {
            this.sendToPhone({ type: 'TV_ERROR', error: 'WebRTC is unsupported on this TV firmware. Use URL / LAN Server Cast mode.' });
            return;
        }

        this._closePeer();
        var pc = new PeerConn(ICE_CONFIG);
        this.pc = pc;
        var isBeamSession = false;

        pc.onicecandidate = function (ev) {
            if (ev.candidate) {
                self.sendToPhone({ type: 'WEBRTC_ICE', candidate: ev.candidate });
            }
        };

        function handleConnState() {
            var st = pc.connectionState || pc.iceConnectionState;
            if (st === 'disconnected' || st === 'failed') {
                // Only warn when a LIVE MediaStream drops (phone locked/backgrounded).
                // Once a Lock-Safe File Beam has finished, TV plays independently from Blob!
                if (self.hasLiveTrack && typeof self.callbacks.onLiveStreamDrop === 'function') {
                    self.callbacks.onLiveStreamDrop();
                } else if (isBeamSession && self.beamMeta && self.beamReceivedBytes < self.beamMeta.size) {
                    var pct = self.beamMeta.size > 0
                        ? Math.floor((self.beamReceivedBytes / self.beamMeta.size) * 100)
                        : 0;
                    self.sendToPhone({
                        type: 'TV_ERROR',
                        error: 'Transfer interrupted at ' + pct + '%. Keep phone unlocked until transfer reaches 100%.'
                    });
                    if (typeof self.callbacks.onBeamError === 'function') {
                        self.callbacks.onBeamError('Transfer interrupted at ' + pct + '% — keep phone unlocked until 100%');
                    }
                    self._closePeer();
                }
            }
        }
        pc.oniceconnectionstatechange = handleConnState;
        pc.onconnectionstatechange = handleConnState;

        // Path A: Live MediaStream (captureStream audio+video tracks — requires phone screen on)
        pc.ontrack = function (ev) {
            self.hasLiveTrack = true;
            var stream = (ev.streams && ev.streams[0]) ? ev.streams[0] : new MediaStream([ev.track]);
            if (typeof self.callbacks.onCastMediaStream === 'function') {
                self.callbacks.onCastMediaStream(stream, msg.title || 'Phone Live Stream');
            }
        };

        // Path B: Lock-Safe LAN File Beam over RTCDataChannel (once 100%, phone can lock/close!)
        pc.ondatachannel = function (ev) {
            isBeamSession = true;
            var ch = ev.channel;
            ch.binaryType = 'arraybuffer';
            ch.onmessage = function (dce) {
                if (typeof dce.data === 'string') {
                    var ctrl;
                    try { ctrl = JSON.parse(dce.data); } catch (e) { return; }
                    if (ctrl.type === 'BEAM_START') {
                        self.beamChunks = [];
                        self.beamReceivedBytes = 0;
                        self.lastAckPct = 0;
                        self.beamMeta = ctrl;
                        if (typeof self.callbacks.onBeamProgress === 'function') {
                            self.callbacks.onBeamProgress(0, ctrl.name, ctrl.size);
                        }
                        self.sendToPhone({ type: 'BEAM_PROGRESS', pct: 0, received: 0, total: ctrl.size });
                    } else if (ctrl.type === 'BEAM_END' && self.beamMeta) {
                        var expected = Number(self.beamMeta.size) || 0;
                        if (expected > 0 && self.beamReceivedBytes < expected) {
                            var pctDone = Math.floor((self.beamReceivedBytes / expected) * 100);
                            var errTxt = 'Incomplete video transfer (' + pctDone + '%, ' +
                                self.beamReceivedBytes + ' / ' + expected + ' bytes). Keep phone unlocked until 100%.';
                            self.beamChunks = [];
                            self.beamMeta = null;
                            self.sendToPhone({ type: 'TV_ERROR', error: errTxt });
                            if (typeof self.callbacks.onBeamError === 'function') {
                                self.callbacks.onBeamError(errTxt);
                            }
                            self._closePeer();
                            return;
                        }
                        try {
                            var prevBlob = self.activeBlobUrl;
                            var blob = new Blob(self.beamChunks, { type: self.beamMeta.mime || 'video/mp4' });
                            self.beamChunks = [];
                            var nextBlob = global.URL.createObjectURL(blob);
                            self.activeBlobUrl = nextBlob;
                            var finishedMeta = self.beamMeta;
                            self.beamMeta = null;
                            isBeamSession = false;

                            if (typeof self.callbacks.onCastUrl === 'function') {
                                self.callbacks.onCastUrl({
                                    url: nextBlob,
                                    title: finishedMeta.name || 'Phone Video',
                                    subtitleText: finishedMeta.subtitleText || '',
                                    forceHtml5: true,
                                    lockSafe: true
                                });
                            }
                            if (prevBlob) {
                                setTimeout(function () {
                                    try { global.URL.revokeObjectURL(prevBlob); } catch (e) {}
                                }, 1500);
                            }
                            self.sendToPhone({ type: 'BEAM_COMPLETE', received: self.beamReceivedBytes });
                            // Release WebRTC PeerConnection shortly after ACK so TV uses minimal RAM
                            // and phone locking/disconnecting never affects local Blob playback.
                            self.closeTimer = setTimeout(function () {
                                self._closePeer();
                            }, 800);
                        } catch (memErr) {
                            self.beamChunks = [];
                            self.beamMeta = null;
                            var oomMsg = 'TV out of memory for this file size. Use LAN Server HTTP link for very large movies.';
                            self.sendToPhone({ type: 'TV_ERROR', error: oomMsg });
                            if (typeof self.callbacks.onBeamError === 'function') {
                                self.callbacks.onBeamError(oomMsg);
                            }
                            self._closePeer();
                        }
                    }
                } else if (dce.data instanceof ArrayBuffer) {
                    if (!self.beamMeta) return;
                    self.beamChunks.push(new Uint8Array(dce.data));
                    self.beamReceivedBytes += dce.data.byteLength;
                    if (self.beamMeta.size > 0) {
                        var pct = Math.min(99, Math.floor((self.beamReceivedBytes / self.beamMeta.size) * 100));
                        if (typeof self.callbacks.onBeamProgress === 'function' && (pct >= self.lastAckPct + 4 || pct === 99)) {
                            self.callbacks.onBeamProgress(pct, self.beamMeta.name, self.beamMeta.size);
                        }
                        if (pct >= self.lastAckPct + 5 || pct === 99) {
                            self.lastAckPct = pct;
                            self.sendToPhone({
                                type: 'BEAM_PROGRESS',
                                pct: pct,
                                received: self.beamReceivedBytes,
                                total: self.beamMeta.size
                            });
                        }
                    }
                }
            };
        };

        var desc = new (global.RTCSessionDescription || Object)(msg.sdp);
        pc.setRemoteDescription(desc).then(function () {
            for (var i = 0; i < self.pendingIce.length; i++) {
                try { pc.addIceCandidate(self.pendingIce[i]); } catch (e) {}
            }
            self.pendingIce = [];
            return pc.createAnswer();
        }).then(function (answer) {
            return pc.setLocalDescription(answer).then(function () {
                self.sendToPhone({ type: 'WEBRTC_ANSWER', sdp: pc.localDescription });
            });
        }).catch(function (err) {
            self.sendToPhone({ type: 'TV_ERROR', error: 'WebRTC negotiation failed: ' + (err && err.message ? err.message : err) });
        });
    };

    PhoneCast.prototype._addIceCandidate = function (cand) {
        if (!cand) return;
        var IceCand = global.RTCIceCandidate;
        var wrapped = IceCand ? new IceCand(cand) : cand;
        if (this.pc && this.pc.remoteDescription && this.pc.remoteDescription.type) {
            try { this.pc.addIceCandidate(wrapped); } catch (e) {}
        } else {
            this.pendingIce.push(wrapped);
        }
    };

    global.PhoneCast = PhoneCast;
})(window);
