# VLC TV for Samsung Tizen OS (Zero-Lag Hardware Edition)

A lightweight (~31 KB), zero-framework media player built specifically for **Samsung Smart TVs running Tizen OS (2016–2026+ models, Tizen 2.4–10.0)**.

- **Pre-Signed Package (`.wgt`, Tizen SDK CA Signed — `author-signature.xml` + `signature1.xml`):** [`VLC-Tizen-TV-signed.wgt` (Direct Download)](https://github.com/surendarbaskaran/vlc-tizen-tv/raw/main/dist/VLC-Tizen-TV-signed.wgt)
- **Unsigned / Re-Signable Package (`.wgt`):** [`VLC-Tizen-TV.wgt` (Direct Download)](https://github.com/surendarbaskaran/vlc-tizen-tv/raw/main/dist/VLC-Tizen-TV.wgt)
- **Phone Cast Mobile Controller (Android & iPhone):** [`https://surendarbaskaran.github.io/vlc-tizen-tv/cast/`](https://surendarbaskaran.github.io/vlc-tizen-tv/cast/)
- **Re-Sign with Your TV's DUID in Google Colab:** [`Open Sign_VLC_Tizen_TV_Colab.ipynb in Colab`](https://colab.research.google.com/github/surendarbaskaran/vlc-tizen-tv/blob/main/tools/Sign_VLC_Tizen_TV_Colab.ipynb)

## New in v1.2.0 — Lock-Safe Phone Casting (Won't Stop When Phone Locks)
1. **Fixed premature `BEAM_END` truncation race condition** and switched **Lock-Safe Transfer** to default on both **Android & iPhone** (using safe 16–32 KB SCTP chunks, sequential `await` pumping, TV byte-count integrity check, and **Screen Wake Lock** during transfer). Once transfer reaches **100%**, **you can lock or close your phone completely** and the TV keeps playing from local TV memory!
2. **Direct URL / M3U / LAN HTTP streams** always play natively on the TV's 4K hardware `AVPlay` decoder — locking or turning off your phone never interrupts playback.
3. **Instant Unlock Reconnect (`REQ_STATE`)**: Unlocking your phone automatically reconnects the cast controller and syncs the live timeline slider from the TV.
4. **Why not native `libVLC` or VLC mobile app's Cast button?** Retail Samsung Tizen TVs block third-party native C/C++ `.tpk` apps (`libVLC`), and the official VLC phone app's Cast button only supports **Google Cast (Chromecast)**—which requires Google's proprietary receiver keys unavailable on Samsung Tizen OS. For multi-GB movies stored on your phone with the phone screen off, use a phone HTTP/DLNA server app or Termux + `tools/lan-media-server.py`.

## Why Zero Lag (App & Whole TV)
1. **Direct SoC Hardware Decoding (`webapis.avplay`)**: Video & audio bypass JavaScript completely and run on Samsung's dedicated hardware media pipeline (supports 4K UHD HDR, HEVC/H.265, H.264, MKV, MP4, TS, HLS `.m3u8`, MPEG-DASH `.mpd`, Dolby Digital/AC3 where supported by TV hardware).
2. **0 DOM Mutations During Playback**: Once the On-Screen Display (OSD) auto-hides after 4 seconds, all DOM updates pause completely (`0` repaints/sec) while transparent hole-punching renders the hardware video plane directly.
3. **Zero Background Load on Deployed TV**: `background-support="disable"` in `config.xml` plus deterministic `avplay.stop()` + `avplay.close()` cleanup on `visibilitychange` / exit ensures **0% CPU and 0 MB RAM** remain allocated when you return to Samsung Smart Hub or other TV apps.
4. **No Heavy Frameworks or GPU-Stalling CSS**: Pure Vanilla JS + GPU-only transforms (no React/bundler overhead, no `backdrop-filter: blur()` frame drops).

---

## Quick Install onto Your Samsung TV

### Step 1 — Enable Developer Mode on Your Samsung TV
1. Connect your Samsung TV and your computer/phone to the **same Wi-Fi / LAN network**.
2. On your Samsung TV, open **Apps**.
3. Press **`1` `2` `3` `4` `5`** on your remote (if using a SolarCell/Smart Remote without number keys, press the **123** button to open the on-screen number pad and enter `12345`).
4. Toggle **Developer Mode** to **ON** and enter your computer/phone's local IP address (e.g. `192.168.1.50`).
5. Hold the **Power** button on the TV remote for ~5 seconds until the TV reboots.

### Step 2A — Easiest 1-Click Install (No Tizen Studio Required)
Every retail Samsung TV requires `.wgt` packages to be signed with a free Samsung Developer Certificate matching your TV's DUID. **[Apps2Samsung](https://github.com/Apps2Samsung/Apps2Samsung)** automates certificate creation, signing, and wireless installation in one click (Windows, macOS, Linux, Android, iOS):
1. Open **Apps2Samsung** and select your Samsung TV on the network.
2. Choose **Custom WGT File** and select `dist/VLC-Tizen-TV.wgt`.
3. Click **Install** (sign in with your Samsung Account once if prompted to generate your TV's certificate).
4. Open **VLC TV** from your TV's **Apps** row!

### Step 2B — Install via Tizen Studio CLI
If you already have Tizen Studio + a Samsung Certificate Profile configured:
```bash
chmod +x build.sh deploy-to-tv.sh
./build.sh
./deploy-to-tv.sh <YOUR_TV_IP> <YOUR_CERT_PROFILE>
```

---

## Streaming Movies from PC / Mac / NAS Over LAN (Zero Transcoding)
Run the included zero-dependency companion server on any folder of movies:
```bash
python3 tools/lan-media-server.py /path/to/your/movies
```
Then open **VLC TV → M3U Playlists** on your Samsung TV and enter:
`http://<YOUR_PC_IP>:8765/playlist.m3u`

## Samsung Remote Shortcuts During Playback
- **OK / Play / Pause**: Play / Pause & wake OSD
- **Left / Right / Rew / FF**: Seek backward / forward
- **CH+ / CH-**: Next / Previous channel or movie in M3U playlist
- **Red Button**: Switch Audio Track
- **Green Button**: Toggle Embedded / External SRT/VTT Subtitles
- **Yellow Button**: Cycle Aspect Ratio (Original, Letterbox, 16:9 Stretch)
- **Blue Button**: Cycle Playback Speed (`0.5x` – `2.0x`)
- **Return / Back**: Save resume position, release hardware decoder, return to menu
