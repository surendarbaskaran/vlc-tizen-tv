/**
 * VLC Tizen TV - Zero-Lag Application Controller, Phone Cast Integration & Spatial D-Pad Navigator (v1.1.0)
 * Designed for 60fps UI responsiveness and 0% DOM overhead while OSD is hidden.
 */
(function (global) {
    'use strict';

    var HISTORY_KEY = 'vlc_tizen_recent_v1';
    var SAVED_M3U_KEY = 'vlc_tizen_m3u_url_v1';

    var SAMPLE_STREAMS = [
        {
            title: 'Big Buck Bunny (1080p H.264 Direct MP4)',
            badge: '1080p MP4',
            meta: 'Direct progressive stream · Zero-lag seek test',
            url: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4',
            sampleSub: '1\n00:00:01,000 --> 00:00:06,000\nVLC Tizen TV — Hardware Decoder Active\n\n2\n00:00:06,500 --> 00:00:13,000\nCast any video directly from your phone via the Phone Cast tab!'
        },
        {
            title: 'Sintel (Open Movie · Cinema Framing + SRT Test)',
            badge: 'Cinema HD',
            meta: 'Wide aspect ratio & external SRT sync verification',
            url: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/Sintel.mp4',
            sampleSub: '1\n00:00:01,000 --> 00:00:07,000\nZero-Lag Subtitle Overlay — Binary Cue Search\n\n2\n00:00:07,500 --> 00:00:15,000\n0 DOM updates/sec when OSD auto-hides during playback'
        },
        {
            title: 'Tears of Steel (4K / Adaptive Visual VFX Showcase)',
            badge: 'High Bitrate',
            meta: 'Live action + CGI high-motion hardware decoder test',
            url: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4',
            sampleSub: ''
        }
    ];

    var VIEW_TITLES = {
        'pane-cast': 'Stream From Your Phone (Android & iPhone)',
        'pane-home': 'Quick Play & Recent Media',
        'pane-usb': 'USB Drives & External Storage',
        'pane-network': 'Open Network Stream (LAN / HTTP / HLS / RTSP)',
        'pane-playlist': 'M3U / IPTV Playlist Player',
        'pane-settings': 'Zero-Lag Hardware & Performance'
    };

    var state = {
        activePaneId: 'pane-cast',
        isPlayingMode: false,
        osdVisible: true,
        osdTimer: null,
        toastTimer: null,
        lastUiSecond: -1,
        lastPhoneReportSec: -1,
        currentMedia: null,
        playlistItems: [],
        activePlaylistIdx: -1,
        usbPathStack: [],
        focusedEl: null
    };

    var els = {};
    var engine = null;
    var phoneCast = null;

    function byId(id) {
        return document.getElementById(id);
    }

    function formatDuration(ms) {
        if (!ms || ms < 0 || !isFinite(ms)) return '00:00:00';
        var totalSec = Math.floor(ms / 1000);
        var h = Math.floor(totalSec / 3600);
        var m = Math.floor((totalSec % 3600) / 60);
        var s = totalSec % 60;
        return (h < 10 ? '0' + h : h) + ':' + (m < 10 ? '0' + m : m) + ':' + (s < 10 ? '0' + s : s);
    }

    function formatBytes(bytes) {
        if (!bytes || bytes <= 0) return '';
        var units = ['B', 'KB', 'MB', 'GB', 'TB'];
        var i = 0;
        var val = bytes;
        while (val >= 1024 && i < units.length - 1) {
            val /= 1024;
            i++;
        }
        return val.toFixed(i > 1 ? 1 : 0) + ' ' + units[i];
    }

    function showToast(msg) {
        if (!els.toast) return;
        els.toast.textContent = msg;
        els.toast.classList.add('show');
        if (state.toastTimer) clearTimeout(state.toastTimer);
        state.toastTimer = setTimeout(function () {
            els.toast.classList.remove('show');
        }, 2800);
    }

    /* ---------------- Persistence (Recent & Resume) ---------------- */
    function loadHistory() {
        try {
            var raw = global.localStorage.getItem(HISTORY_KEY);
            return raw ? JSON.parse(raw) : [];
        } catch (e) {
            return [];
        }
    }

    function saveHistoryProgress(item, posMs, durMs) {
        if (!item || !item.url || /^blob:|^webrtc:/i.test(item.url)) return;
        try {
            var list = loadHistory();
            var filtered = [];
            for (var i = 0; i < list.length; i++) {
                if (list[i].url !== item.url) filtered.push(list[i]);
            }
            filtered.unshift({
                title: item.title || item.url.split('/').pop() || 'Media Stream',
                url: item.url,
                resumeMs: (durMs > 15000 && posMs > 5000 && posMs < durMs - 10000) ? posMs : 0,
                durationMs: durMs || 0,
                updatedAt: Date.now()
            });
            if (filtered.length > 12) filtered.length = 12;
            global.localStorage.setItem(HISTORY_KEY, JSON.stringify(filtered));
        } catch (e) {}
    }

    function getSavedResumeMs(url) {
        var list = loadHistory();
        for (var i = 0; i < list.length; i++) {
            if (list[i].url === url && list[i].resumeMs > 3000) {
                return list[i].resumeMs;
            }
        }
        return 0;
    }

    /* ---------------- Spatial 2D D-Pad Navigation ---------------- */
    function isVisibleFocusable(el) {
        if (!el || el.disabled) return false;
        var rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    }

    function getActiveFocusables() {
        var root = state.isPlayingMode ? els.playerOsd : els.appShell;
        if (!root) return [];
        var nodes = root.querySelectorAll('.tv-focusable');
        var list = [];
        for (var i = 0; i < nodes.length; i++) {
            if (isVisibleFocusable(nodes[i])) list.push(nodes[i]);
        }
        return list;
    }

    function setTvFocus(el) {
        if (!el) return;
        if (state.focusedEl && state.focusedEl !== el) {
            state.focusedEl.classList.remove('tv-focused');
        }
        state.focusedEl = el;
        el.classList.add('tv-focused');
        try {
            el.focus({ preventScroll: false });
        } catch (e) {
            try { el.focus(); } catch (ignore) {}
        }
    }

    function moveSpatialFocus(direction) {
        var candidates = getActiveFocusables();
        if (!candidates.length) return;

        var current = state.focusedEl;
        if (!current || candidates.indexOf(current) === -1) {
            setTvFocus(candidates[0]);
            return;
        }

        var curRect = current.getBoundingClientRect();
        var cx = curRect.left + curRect.width / 2;
        var cy = curRect.top + curRect.height / 2;

        var best = null;
        var bestScore = Infinity;

        for (var i = 0; i < candidates.length; i++) {
            var el = candidates[i];
            if (el === current) continue;
            var r = el.getBoundingClientRect();
            var tx = r.left + r.width / 2;
            var ty = r.top + r.height / 2;
            var dx = tx - cx;
            var dy = ty - cy;

            var valid = false;
            var primary = 0;
            var ortho = 0;

            if (direction === 'LEFT' && dx < -6) {
                valid = true; primary = -dx; ortho = Math.abs(dy);
            } else if (direction === 'RIGHT' && dx > 6) {
                valid = true; primary = dx; ortho = Math.abs(dy);
            } else if (direction === 'UP' && dy < -6) {
                valid = true; primary = -dy; ortho = Math.abs(dx);
            } else if (direction === 'DOWN' && dy > 6) {
                valid = true; primary = dy; ortho = Math.abs(dx);
            }

            if (valid) {
                var score = primary + ortho * 2.35;
                if (score < bestScore) {
                    bestScore = score;
                    best = el;
                }
            }
        }

        if (best) {
            setTvFocus(best);
        }
    }

    /* ---------------- View Switching ---------------- */
    function switchPane(paneId) {
        state.activePaneId = paneId;
        els.stageTitle.textContent = VIEW_TITLES[paneId] || 'VLC TV';

        var navBtns = els.railNav.querySelectorAll('.nav-btn');
        for (var i = 0; i < navBtns.length; i++) {
            var btn = navBtns[i];
            if (btn.getAttribute('data-view') === paneId) {
                btn.classList.add('active-tab');
            } else {
                btn.classList.remove('active-tab');
            }
        }

        var panes = document.querySelectorAll('.view-pane');
        for (var j = 0; j < panes.length; j++) {
            if (panes[j].id === paneId) {
                panes[j].classList.add('active-pane');
            } else {
                panes[j].classList.remove('active-pane');
            }
        }

        if (paneId === 'pane-home') renderRecentHistory();
        if (paneId === 'pane-usb' && state.usbPathStack.length === 0) scanUsbRoot();
    }

    /* ---------------- Phone Cast QR & Handler Setup ---------------- */
    function renderCastQrAndCode() {
        if (!phoneCast) return;
        var url = phoneCast.getPairUrl();
        els.castRoomCode.textContent = phoneCast.getFormattedCode();
        els.castShortUrl.textContent = url;
        if (global.QRCodeLite) {
            try {
                els.castQrBox.innerHTML = global.QRCodeLite.renderSvg(url, 200);
            } catch (e) {
                els.castQrBox.textContent = phoneCast.getFormattedCode();
            }
        }
    }

    function initPhoneCast() {
        if (!global.PhoneCast) return;
        phoneCast = new global.PhoneCast({
            onStatus: function (info) {
                els.castLiveBadge.textContent = info.statusText;
                els.castRoomCode.textContent = info.formattedCode;
                if (info.phoneName) {
                    els.castRailStatus.textContent = 'Phone: ' + info.phoneName;
                    els.castRailDot.style.backgroundColor = 'var(--status-ok)';
                } else {
                    els.castRailStatus.textContent = 'Cast Code: ' + info.formattedCode;
                    els.castRailDot.style.backgroundColor = info.ready ? 'var(--vlc-amber)' : 'var(--text-muted)';
                }
            },
            onPhonePaired: function (phoneName) {
                showToast('Phone connected: ' + phoneName);
            },
            onCastUrl: function (req) {
                state.activePlaylistIdx = -1;
                showToast(req.lockSafe ? 'Transfer complete — safe to lock your phone!' : ('Casting from phone: ' + (req.title || 'Stream')));
                startMediaPlayback({
                    title: req.title || 'Phone Cast Video',
                    url: req.url,
                    subtitleText: req.subtitleText || '',
                    subtitleUrl: req.subtitleUrl || '',
                    forceHtml5: !!req.forceHtml5,
                    resumeMs: req.forceHtml5 ? 0 : getSavedResumeMs(req.url)
                });
            },
            onCastMediaStream: function (stream, title) {
                state.activePlaylistIdx = -1;
                startLiveWebRtcPlayback(stream, title);
            },
            onBeamProgress: function (pct, fileName, totalBytes) {
                if (pct === 0) {
                    showToast('Receiving ' + fileName + ' (keep phone unlocked until 100%)');
                }
                els.castLiveBadge.textContent = 'Receiving ' + fileName + ': ' + pct + '% (' + formatBytes(totalBytes) + ')';
                if (state.isPlayingMode) {
                    els.bufferText.textContent = 'Transferring from Phone: ' + pct + '%';
                    els.bufferIndicator.classList.add('visible');
                }
            },
            onBeamError: function (errMsg) {
                els.bufferIndicator.classList.remove('visible');
                els.castLiveBadge.textContent = 'Transfer interrupted — retry with phone unlocked';
                showToast(errMsg);
            },
            onLiveStreamDrop: function () {
                showToast('Phone locked/disconnected — use Lock-Safe Transfer to keep playing with phone off');
                els.castLiveBadge.textContent = 'Live stream paused (phone locked)';
            },
            onRequestState: function () {
                phoneCast.reportPlaybackState({
                    state: state.isPlayingMode ? engine.state : 'IDLE',
                    title: state.isPlayingMode && state.currentMedia ? state.currentMedia.title : 'Ready',
                    currentTimeMs: state.isPlayingMode ? engine.currentTimeMs : 0,
                    durationMs: state.isPlayingMode ? engine.durationMs : 0,
                    speed: els.osdSpeed.textContent
                });
            },
            onCastM3u: function (content, label) {
                parseAndRenderM3U(content, label || 'Phone M3U');
                if (!state.isPlayingMode) {
                    switchPane('pane-playlist');
                }
            },
            onCastSubtitle: function (subContent, label) {
                var count = engine.loadExternalSubtitleText(subContent, label || 'Phone SRT');
                showToast(count > 0 ? ('Loaded ' + count + ' subtitle cues from phone') : 'Invalid SRT/VTT file');
            },
            onRemoteCmd: function (cmd, val) {
                if (!state.isPlayingMode && cmd !== 'STOP') return;
                switch (cmd) {
                    case 'PLAY_PAUSE':
                        engine.togglePlayPause();
                        showOsd();
                        break;
                    case 'SEEK_REL':
                        engine.seekRelative(Number(val) || 0);
                        showOsd();
                        break;
                    case 'SEEK_TO':
                        engine.seekToMs(Number(val) || 0);
                        showOsd();
                        break;
                    case 'AUDIO':
                        showToast('Audio: ' + engine.cycleAudioTrack());
                        break;
                    case 'SUBTITLES':
                        showToast('Subtitles: ' + engine.cycleSubtitleTrack());
                        break;
                    case 'ASPECT':
                        showToast('Aspect: ' + engine.cycleDisplayMode());
                        break;
                    case 'SPEED':
                        var spd = engine.cycleSpeed();
                        els.osdSpeed.textContent = spd;
                        showToast('Speed: ' + spd);
                        break;
                    case 'STOP':
                        if (state.isPlayingMode) stopMediaPlayback();
                        break;
                }
            }
        });

        renderCastQrAndCode();
        phoneCast.start();

        byId('btn-new-cast-code').addEventListener('click', function () {
            phoneCast.regenerateRoom();
            renderCastQrAndCode();
            showToast('Generated new pairing code: ' + phoneCast.getFormattedCode());
        });

        byId('btn-goto-quickplay').addEventListener('click', function () {
            switchPane('pane-home');
            var firstSample = els.sampleGrid.querySelector('.media-card');
            setTvFocus(firstSample || byId('nav-home'));
        });
    }

    /* ---------------- Quick Play & Recent Rendering ---------------- */
    function renderSampleStreams() {
        var html = '';
        for (var i = 0; i < SAMPLE_STREAMS.length; i++) {
            var s = SAMPLE_STREAMS[i];
            html += '<button type="button" class="media-card tv-focusable" data-sample-idx="' + i + '">' +
                '<div class="media-card-top">' +
                    '<div class="media-card-title">' + escapeHtml(s.title) + '</div>' +
                    '<span class="media-badge">' + escapeHtml(s.badge) + '</span>' +
                '</div>' +
                '<div class="media-card-meta">' + escapeHtml(s.meta) + '</div>' +
            '</button>';
        }
        els.sampleGrid.innerHTML = html;

        var cards = els.sampleGrid.querySelectorAll('.media-card');
        for (var k = 0; k < cards.length; k++) {
            cards[k].addEventListener('click', function () {
                var idx = parseInt(this.getAttribute('data-sample-idx'), 10);
                var stream = SAMPLE_STREAMS[idx];
                if (stream) {
                    startMediaPlayback({
                        title: stream.title,
                        url: stream.url,
                        subtitleText: stream.sampleSub || ''
                    });
                }
            });
        }
    }

    function renderRecentHistory() {
        var list = loadHistory();
        if (!list.length) {
            els.recentList.innerHTML = '<div class="stat-box"><span class="list-sub">No recent streams yet. Cast a video from your phone or select a test stream above.</span></div>';
            return;
        }
        var html = '';
        for (var i = 0; i < list.length; i++) {
            var item = list[i];
            var resumeTag = item.resumeMs > 3000 ? ('Resume at ' + formatDuration(item.resumeMs)) : 'Play from start';
            html += '<button type="button" class="list-row tv-focusable" data-hist-idx="' + i + '">' +
                '<div class="list-row-main">' +
                    '<div class="list-icon">▶</div>' +
                    '<div style="min-width:0;">' +
                        '<div class="list-title">' + escapeHtml(item.title) + '</div>' +
                        '<div class="list-sub">' + escapeHtml(item.url) + '</div>' +
                    '</div>' +
                '</div>' +
                '<span class="media-badge">' + escapeHtml(resumeTag) + '</span>' +
            '</button>';
        }
        els.recentList.innerHTML = html;

        var rows = els.recentList.querySelectorAll('.list-row');
        for (var j = 0; j < rows.length; j++) {
            rows[j].addEventListener('click', function () {
                var idx = parseInt(this.getAttribute('data-hist-idx'), 10);
                var entry = list[idx];
                if (entry) {
                    startMediaPlayback({
                        title: entry.title,
                        url: entry.url,
                        resumeMs: entry.resumeMs || 0
                    });
                }
            });
        }
    }

    /* ---------------- USB Storage Browser ---------------- */
    function scanUsbRoot() {
        state.usbPathStack = [];
        els.usbBreadcrumb.textContent = 'USB Ports / Attached Drives';
        global.TizenBridge.listUsbStorages(function (storages, infoMsg) {
            if (!storages.length) {
                var msg = infoMsg || 'No USB storage drive detected. Plug an exFAT / NTFS / FAT32 USB drive into your Samsung TV and press "Scan USB Ports".';
                els.usbList.innerHTML = '<div class="stat-box"><div class="stat-v" style="font-size:0.98rem;">No Mounted USB Drive</div><div class="list-sub" style="margin-top:0.35rem;">' + escapeHtml(msg) + '</div></div>';
                return;
            }
            var html = '';
            for (var i = 0; i < storages.length; i++) {
                var st = storages[i];
                html += '<button type="button" class="list-row tv-focusable" data-usb-root="' + escapeHtml(st.label) + '">' +
                    '<div class="list-row-main">' +
                        '<div class="list-icon">USB</div>' +
                        '<div>' +
                            '<div class="list-title">' + escapeHtml(st.displayName) + '</div>' +
                            '<div class="list-sub">Mounted External Storage · Press OK to browse folders</div>' +
                        '</div>' +
                    '</div>' +
                    '<span class="media-badge">MOUNTED</span>' +
                '</button>';
            }
            els.usbList.innerHTML = html;

            var rows = els.usbList.querySelectorAll('.list-row');
            for (var k = 0; k < rows.length; k++) {
                rows[k].addEventListener('click', function () {
                    var label = this.getAttribute('data-usb-root');
                    openUsbFolder(label);
                });
            }
        });
    }

    function openUsbFolder(virtualPath) {
        state.usbPathStack.push(virtualPath);
        els.usbBreadcrumb.textContent = virtualPath;
        global.TizenBridge.browseDirectory(virtualPath, function (entries, err) {
            if (err) {
                els.usbList.innerHTML = '<div class="stat-box"><span class="list-sub">Error reading USB folder: ' + escapeHtml(err) + '</span></div>';
                return;
            }
            if (!entries.length) {
                els.usbList.innerHTML = '<div class="stat-box"><span class="list-sub">No supported video, audio, or M3U files in this folder.</span></div>';
                return;
            }

            var html = '';
            for (var i = 0; i < entries.length; i++) {
                var e = entries[i];
                var iconText = e.kind === 'dir' ? 'DIR' : (e.kind === 'playlist' ? 'M3U' : 'VID');
                var subBadge = e.sidecarSub ? ' · +SRT' : '';
                var meta = e.kind === 'dir' ? 'Folder' : (formatBytes(e.size) + subBadge);
                html += '<button type="button" class="list-row tv-focusable" data-usb-idx="' + i + '">' +
                    '<div class="list-row-main">' +
                        '<div class="list-icon">' + iconText + '</div>' +
                        '<div style="min-width:0;">' +
                            '<div class="list-title">' + escapeHtml(e.name) + '</div>' +
                            '<div class="list-sub">' + escapeHtml(meta) + '</div>' +
                        '</div>' +
                    '</div>' +
                    '<span class="media-badge">' + (e.kind === 'dir' ? 'OPEN' : 'PLAY') + '</span>' +
                '</button>';
            }
            els.usbList.innerHTML = html;

            var rows = els.usbList.querySelectorAll('.list-row');
            for (var k = 0; k < rows.length; k++) {
                rows[k].addEventListener('click', function () {
                    var idx = parseInt(this.getAttribute('data-usb-idx'), 10);
                    var chosen = entries[idx];
                    if (!chosen) return;
                    if (chosen.kind === 'dir') {
                        openUsbFolder(chosen.virtualPath);
                    } else if (chosen.kind === 'playlist') {
                        global.TizenBridge.readTextFile(chosen.virtualPath, function (txt, readErr) {
                            if (readErr || !txt) {
                                showToast('Unable to read M3U file');
                                return;
                            }
                            parseAndRenderM3U(txt, chosen.name);
                            switchPane('pane-playlist');
                        });
                    } else {
                        if (chosen.sidecarSub) {
                            global.TizenBridge.readTextFile(chosen.sidecarSub.virtualPath, function (subTxt) {
                                startMediaPlayback({
                                    title: chosen.name,
                                    url: chosen.uri,
                                    resumeMs: getSavedResumeMs(chosen.uri),
                                    subtitleText: subTxt || '',
                                    subtitleLabel: chosen.sidecarSub.name
                                });
                            });
                        } else {
                            startMediaPlayback({
                                title: chosen.name,
                                url: chosen.uri,
                                resumeMs: getSavedResumeMs(chosen.uri)
                            });
                        }
                    }
                });
            }
        });
    }

    function navigateUsbUp() {
        if (state.usbPathStack.length <= 1) {
            scanUsbRoot();
            return;
        }
        state.usbPathStack.pop();
        var parentPath = state.usbPathStack.pop();
        openUsbFolder(parentPath);
    }

    /* ---------------- M3U / IPTV Playlist Parser ---------------- */
    function parseM3UContent(raw) {
        var lines = (raw || '').replace(/\r\n/g, '\n').split('\n');
        var items = [];
        var pendingTitle = '';
        var pendingGroup = 'Playlist';

        for (var i = 0; i < lines.length; i++) {
            var line = lines[i].trim();
            if (!line) continue;
            if (line.indexOf('#EXTINF:') === 0) {
                var commaIdx = line.lastIndexOf(',');
                pendingTitle = commaIdx !== -1 ? line.slice(commaIdx + 1).trim() : 'Stream';
                var grpMatch = line.match(/group-title="([^"]+)"/i);
                pendingGroup = grpMatch ? grpMatch[1] : 'Channels';
            } else if (line.charAt(0) !== '#') {
                items.push({
                    title: pendingTitle || line.split('/').pop() || ('Track ' + (items.length + 1)),
                    group: pendingGroup,
                    url: line
                });
                pendingTitle = '';
                pendingGroup = 'Playlist';
            }
        }
        return items;
    }

    function parseAndRenderM3U(rawText, sourceLabel) {
        var items = parseM3UContent(rawText);
        state.playlistItems = items;
        els.playlistLabel.textContent = (sourceLabel ? sourceLabel + ' · ' : '') + items.length + ' items loaded (CH+ / CH- to switch)';

        if (!items.length) {
            els.m3uList.innerHTML = '<div class="stat-box"><span class="list-sub">No playable entries found in M3U playlist.</span></div>';
            return;
        }

        var maxRender = Math.min(items.length, 250);
        var html = '';
        for (var i = 0; i < maxRender; i++) {
            var it = items[i];
            html += '<button type="button" class="list-row tv-focusable" data-m3u-idx="' + i + '">' +
                '<div class="list-row-main">' +
                    '<div class="list-icon">' + (i + 1) + '</div>' +
                    '<div style="min-width:0;">' +
                        '<div class="list-title">' + escapeHtml(it.title) + '</div>' +
                        '<div class="list-sub">' + escapeHtml(it.group + ' · ' + it.url) + '</div>' +
                    '</div>' +
                '</div>' +
                '<span class="media-badge">PLAY</span>' +
            '</button>';
        }
        els.m3uList.innerHTML = html;

        var rows = els.m3uList.querySelectorAll('.list-row');
        for (var k = 0; k < rows.length; k++) {
            rows[k].addEventListener('click', function () {
                var idx = parseInt(this.getAttribute('data-m3u-idx'), 10);
                playPlaylistIndex(idx);
            });
        }
        showToast('Loaded ' + items.length + ' playlist streams');
    }

    function playPlaylistIndex(idx) {
        if (!state.playlistItems.length) return;
        if (idx < 0) idx = state.playlistItems.length - 1;
        if (idx >= state.playlistItems.length) idx = 0;
        state.activePlaylistIdx = idx;
        var item = state.playlistItems[idx];
        startMediaPlayback({
            title: '[' + (idx + 1) + '/' + state.playlistItems.length + '] ' + item.title,
            url: item.url
        });
    }

    /* ---------------- Zero-Lag Video Player & OSD Lifecycle ---------------- */
    function showOsd() {
        if (!state.osdVisible) {
            state.osdVisible = true;
            els.playerOsd.classList.remove('osd-hidden');
            updateProgressDom(engine.currentTimeMs, engine.durationMs);
        }
        if (state.osdTimer) clearTimeout(state.osdTimer);
        state.osdTimer = setTimeout(function () {
            if (state.isPlayingMode && engine.state === 'PLAYING') {
                hideOsd();
            }
        }, 4000);
    }

    function hideOsd() {
        state.osdVisible = false;
        els.playerOsd.classList.add('osd-hidden');
        if (state.osdTimer) {
            clearTimeout(state.osdTimer);
            state.osdTimer = null;
        }
    }

    function reportStateToPhoneThrottled(curMs, durMs) {
        if (!phoneCast) return;
        var sec = Math.floor((curMs || 0) / 1000);
        if (sec === state.lastPhoneReportSec) return;
        state.lastPhoneReportSec = sec;
        phoneCast.reportPlaybackState({
            state: engine.state,
            title: state.currentMedia ? state.currentMedia.title : '',
            currentTimeMs: curMs,
            durationMs: durMs,
            speed: els.osdSpeed.textContent
        });
    }

    function updateProgressDom(curMs, durMs) {
        reportStateToPhoneThrottled(curMs, durMs);

        // CRITICAL ZERO-LAG OPTIMIZATION:
        // Zero DOM writes while OSD is hidden during movie playback!
        if (!state.osdVisible) return;

        var curSec = Math.floor((curMs || 0) / 1000);
        if (curSec === state.lastUiSecond) return;
        state.lastUiSecond = curSec;

        els.osdTimeCur.textContent = formatDuration(curMs);
        els.osdTimeDur.textContent = durMs > 0 ? formatDuration(durMs) : 'LIVE';
        var pct = (durMs > 0) ? Math.min(100, Math.max(0, (curMs / durMs) * 100)) : 100;
        els.osdProgressFill.style.width = pct.toFixed(2) + '%';
    }

    function enterFullScreenPlayerUi(title, engineBadgeText) {
        state.isPlayingMode = true;
        state.lastUiSecond = -1;
        state.lastPhoneReportSec = -1;

        document.documentElement.classList.add('playing-mode');
        document.body.classList.add('playing-mode');

        els.osdTitle.textContent = title;
        els.osdEngineBadge.textContent = engineBadgeText;
        els.osdResBadge.textContent = engine.getBufferProfileInfo().label;
        els.osdPlayPause.textContent = 'Pause';
        els.osdSpeed.textContent = '1.0x';
        els.subtitleOverlay.textContent = '';

        showOsd();
        setTvFocus(els.osdPlayPause);
    }

    function startLiveWebRtcPlayback(mediaStream, title) {
        state.currentMedia = { title: title || 'Phone Live Stream', url: 'webrtc://phone' };
        enterFullScreenPlayerUi(title || 'Phone Live Wi-Fi Stream', 'Phone Wi-Fi Direct');
        els.osdResBadge.textContent = 'Zero-Lag LAN WebRTC';
        engine.playMediaStream(mediaStream);
    }

    function startMediaPlayback(mediaReq) {
        if (!mediaReq || !mediaReq.url) {
            showToast('Please enter a valid stream URL');
            return;
        }

        state.currentMedia = mediaReq;
        var badge = (engine.useHardware && !mediaReq.forceHtml5 && !/^blob:/i.test(mediaReq.url))
            ? 'AVPlay HW SoC'
            : 'HTML5 Direct';
        enterFullScreenPlayerUi(mediaReq.title || mediaReq.url, badge);

        if (mediaReq.subtitleUrl) {
            fetchTextUrl(mediaReq.subtitleUrl, function (subText) {
                engine.openAndPlay(mediaReq.url, {
                    resumeMs: mediaReq.resumeMs || 0,
                    subtitleText: subText || '',
                    subtitleLabel: 'External URL Sub',
                    forceHtml5: !!mediaReq.forceHtml5
                });
            });
        } else {
            engine.openAndPlay(mediaReq.url, {
                resumeMs: mediaReq.resumeMs || 0,
                subtitleText: mediaReq.subtitleText || '',
                subtitleLabel: mediaReq.subtitleLabel || 'External Sub',
                forceHtml5: !!mediaReq.forceHtml5
            });
        }
    }

    function stopMediaPlayback() {
        if (state.currentMedia && engine) {
            saveHistoryProgress(state.currentMedia, engine.currentTimeMs, engine.durationMs);
        }
        if (state.osdTimer) {
            clearTimeout(state.osdTimer);
            state.osdTimer = null;
        }
        engine.releaseHardware();

        state.isPlayingMode = false;
        document.documentElement.classList.remove('playing-mode');
        document.body.classList.remove('playing-mode');
        els.bufferIndicator.classList.remove('visible');
        els.subtitleOverlay.textContent = '';

        if (phoneCast) {
            phoneCast.reportPlaybackState({ state: 'IDLE', title: 'Stopped', currentTimeMs: 0, durationMs: 0 });
        }

        if (state.activePaneId === 'pane-home') {
            renderRecentHistory();
        }

        var activeTabBtn = els.railNav.querySelector('.nav-btn.active-tab');
        setTvFocus(activeTabBtn || byId('nav-cast'));
    }

    function fetchTextUrl(url, callback) {
        try {
            var xhr = new XMLHttpRequest();
            xhr.open('GET', url, true);
            xhr.timeout = 8000;
            xhr.onload = function () {
                if (xhr.status >= 200 && xhr.status < 300) {
                    callback(xhr.responseText, null);
                } else {
                    callback(null, 'HTTP ' + xhr.status);
                }
            };
            xhr.onerror = function () { callback(null, 'Network/CORS error'); };
            xhr.ontimeout = function () { callback(null, 'Request timed out'); };
            xhr.send();
        } catch (e) {
            callback(null, e.message || 'Request error');
        }
    }

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function cleanShutdown() {
        if (phoneCast) phoneCast.destroy();
        if (engine) engine.releaseHardware();
    }

    /* ---------------- Remote & Keyboard Input Router ---------------- */
    function handleKeyDown(e) {
        var activeTag = document.activeElement ? document.activeElement.tagName : '';
        var isTyping = (activeTag === 'INPUT' || activeTag === 'TEXTAREA');
        var action = global.TizenBridge.translateKey(e.keyCode, isTyping);

        if (!action) return;

        if (isTyping && (action === 'LEFT' || action === 'RIGHT')) return;
        if (isTyping && action === 'ENTER') {
            document.activeElement.blur();
            return;
        }
        if (isTyping && action === 'BACK') {
            e.preventDefault();
            document.activeElement.blur();
            return;
        }

        e.preventDefault();

        if (state.isPlayingMode) {
            handlePlayerKeyAction(action);
        } else {
            handleMenuKeyAction(action);
        }
    }

    function handlePlayerKeyAction(action) {
        if (!state.osdVisible && (action === 'UP' || action === 'DOWN' || action === 'ENTER' || action === 'INFO')) {
            showOsd();
            return;
        }

        showOsd();

        switch (action) {
            case 'BACK':
            case 'STOP':
                stopMediaPlayback();
                break;
            case 'PLAY_PAUSE':
                engine.togglePlayPause();
                break;
            case 'PLAY':
                engine.play();
                break;
            case 'PAUSE':
                engine.pause();
                break;
            case 'REWIND':
                engine.seekRelative(-15000);
                showToast('Rewind -15s');
                break;
            case 'FF':
                engine.seekRelative(15000);
                showToast('Forward +15s');
                break;
            case 'LEFT':
                moveSpatialFocus('LEFT');
                break;
            case 'RIGHT':
                moveSpatialFocus('RIGHT');
                break;
            case 'UP':
                moveSpatialFocus('UP');
                break;
            case 'DOWN':
                moveSpatialFocus('DOWN');
                break;
            case 'ENTER':
                if (state.focusedEl) state.focusedEl.click();
                break;
            case 'CH_UP':
            case 'NEXT':
                if (state.playlistItems.length > 0) playPlaylistIndex(state.activePlaylistIdx + 1);
                break;
            case 'CH_DOWN':
            case 'PREV':
                if (state.playlistItems.length > 0) playPlaylistIndex(state.activePlaylistIdx - 1);
                break;
            case 'RED':
                showToast('Audio: ' + engine.cycleAudioTrack());
                break;
            case 'GREEN':
            case 'CAPTION':
                showToast('Subtitles: ' + engine.cycleSubtitleTrack());
                break;
            case 'YELLOW':
                showToast('Aspect: ' + engine.cycleDisplayMode());
                break;
            case 'BLUE':
                var spd = engine.cycleSpeed();
                els.osdSpeed.textContent = spd;
                showToast('Playback Speed: ' + spd);
                break;
            case 'EXIT':
                global.TizenBridge.exitApp(cleanShutdown);
                break;
        }
    }

    function handleMenuKeyAction(action) {
        switch (action) {
            case 'LEFT':
            case 'RIGHT':
            case 'UP':
            case 'DOWN':
                moveSpatialFocus(action);
                break;
            case 'ENTER':
                if (state.focusedEl) state.focusedEl.click();
                break;
            case 'BACK':
                if (state.activePaneId === 'pane-usb' && state.usbPathStack.length > 0) {
                    navigateUsbUp();
                } else if (state.activePaneId !== 'pane-cast') {
                    switchPane('pane-cast');
                    setTvFocus(byId('nav-cast'));
                } else {
                    global.TizenBridge.exitApp(cleanShutdown);
                }
                break;
            case 'EXIT':
                global.TizenBridge.exitApp(cleanShutdown);
                break;
        }
    }

    /* ---------------- Initialization ---------------- */
    function init() {
        global.TizenBridge.init();

        els = {
            appShell: byId('app-shell'),
            railNav: byId('rail-nav'),
            stageTitle: byId('stage-title'),
            castQrBox: byId('cast-qr-box'),
            castRoomCode: byId('cast-room-code'),
            castLiveBadge: byId('cast-live-badge'),
            castShortUrl: byId('cast-short-url'),
            castRailDot: byId('cast-rail-dot'),
            castRailStatus: byId('cast-rail-status'),
            sampleGrid: byId('sample-streams-grid'),
            recentList: byId('recent-history-list'),
            usbBreadcrumb: byId('usb-breadcrumb'),
            usbList: byId('usb-files-list'),
            inputStreamUrl: byId('input-stream-url'),
            inputSubUrl: byId('input-sub-url'),
            inputM3uUrl: byId('input-m3u-url'),
            playlistLabel: byId('playlist-count-label'),
            m3uList: byId('m3u-items-list'),
            railEngineName: byId('rail-engine-name'),
            railBufferMode: byId('rail-buffer-mode'),
            statDecoder: byId('stat-decoder'),
            statModel: byId('stat-model'),
            statUhd: byId('stat-uhd'),
            btnCycleBuffer: byId('btn-cycle-buffer'),
            playerView: byId('player-view'),
            playerOsd: byId('player-osd'),
            subtitleOverlay: byId('subtitle-overlay'),
            bufferIndicator: byId('buffer-indicator'),
            bufferText: byId('buffer-text'),
            osdTitle: byId('osd-media-title'),
            osdEngineBadge: byId('osd-engine-badge'),
            osdResBadge: byId('osd-res-badge'),
            osdTimeCur: byId('osd-time-cur'),
            osdTimeDur: byId('osd-time-dur'),
            osdProgressTrack: byId('osd-progress-track'),
            osdProgressFill: byId('osd-progress-fill'),
            osdPlayPause: byId('osd-playpause'),
            osdSpeed: byId('osd-speed'),
            toast: byId('toast-banner')
        };

        engine = new global.AVPlayEngine({
            videoElement: byId('html5-player'),
            callbacks: {
                onBufferStart: function () {
                    els.bufferText.textContent = 'Buffering Stream...';
                    els.bufferIndicator.classList.add('visible');
                },
                onBufferProgress: function (pct) {
                    els.bufferText.textContent = 'Buffering ' + pct + '%';
                },
                onBufferComplete: function () {
                    els.bufferIndicator.classList.remove('visible');
                },
                onStateChange: function (st) {
                    els.osdPlayPause.textContent = (st === 'PAUSED') ? 'Play' : 'Pause';
                    if (st === 'PLAYING') showOsd();
                    if (phoneCast) {
                        phoneCast.reportPlaybackState({
                            state: st,
                            title: state.currentMedia ? state.currentMedia.title : '',
                            currentTimeMs: engine.currentTimeMs,
                            durationMs: engine.durationMs,
                            speed: els.osdSpeed.textContent
                        });
                    }
                },
                onMeta: function (meta) {
                    if (meta.engine) els.osdEngineBadge.textContent = meta.engine;
                    if (meta.videoMeta && meta.videoMeta.width > 0) {
                        els.osdResBadge.textContent = meta.videoMeta.width + '×' + meta.videoMeta.height + ' · ' + meta.videoMeta.codec;
                    }
                    state.lastUiSecond = -1;
                    updateProgressDom(engine.currentTimeMs, meta.durationMs);
                },
                onTimeUpdate: function (curMs, durMs) {
                    updateProgressDom(curMs, durMs);
                },
                onSubtitleText: function (txt) {
                    els.subtitleOverlay.textContent = txt || '';
                },
                onEnded: function () {
                    if (state.playlistItems.length > 0 && state.activePlaylistIdx !== -1 && state.activePlaylistIdx + 1 < state.playlistItems.length) {
                        playPlaylistIndex(state.activePlaylistIdx + 1);
                    } else {
                        stopMediaPlayback();
                    }
                },
                onError: function (errMsg) {
                    els.bufferIndicator.classList.remove('visible');
                    showToast(errMsg);
                }
            }
        });

        var engineLabel = engine.useHardware ? 'Decoder: AVPlay HW + Failover' : 'Decoder: HTML5 Video';
        els.railEngineName.textContent = engineLabel;
        els.statDecoder.textContent = engine.useHardware ? 'Samsung AVPlay SoC (+HTML5/WebRTC)' : 'HTML5 Browser Engine';
        els.statModel.textContent = global.TizenBridge.modelCode + ' (' + global.TizenBridge.firmware + ')';
        els.statUhd.textContent = global.TizenBridge.isUhdSupported ? '4K UHD Enabled (SET_MODE_4K)' : (engine.useHardware ? '1080p Native Panel' : 'Auto Viewport');

        var navButtons = els.railNav.querySelectorAll('.nav-btn');
        for (var i = 0; i < navButtons.length; i++) {
            navButtons[i].addEventListener('click', function () {
                switchPane(this.getAttribute('data-view'));
            });
        }

        renderSampleStreams();
        renderRecentHistory();
        initPhoneCast();

        byId('btn-clear-history').addEventListener('click', function () {
            try { global.localStorage.removeItem(HISTORY_KEY); } catch (e) {}
            renderRecentHistory();
            showToast('Playback history cleared');
        });

        byId('btn-usb-refresh').addEventListener('click', scanUsbRoot);
        byId('btn-usb-up').addEventListener('click', navigateUsbUp);
        global.TizenBridge.watchUsbChanges(function () {
            showToast('USB storage change detected');
            if (state.activePaneId === 'pane-usb') scanUsbRoot();
        });

        var chips = byId('url-quick-chips').querySelectorAll('.tv-chip');
        for (var c = 0; c < chips.length; c++) {
            chips[c].addEventListener('click', function () {
                els.inputStreamUrl.value += this.getAttribute('data-snippet');
            });
        }
        byId('btn-play-network').addEventListener('click', function () {
            var url = els.inputStreamUrl.value.trim();
            var sub = els.inputSubUrl.value.trim();
            state.activePlaylistIdx = -1;
            startMediaPlayback({
                title: url.split('/').pop() || 'Network Stream',
                url: url,
                subtitleUrl: sub || '',
                resumeMs: getSavedResumeMs(url)
            });
        });
        byId('btn-clear-network').addEventListener('click', function () {
            els.inputStreamUrl.value = '';
            els.inputSubUrl.value = '';
        });

        try {
            var savedM3u = global.localStorage.getItem(SAVED_M3U_KEY);
            if (savedM3u) els.inputM3uUrl.value = savedM3u;
        } catch (e) {}

        byId('btn-load-m3u').addEventListener('click', function () {
            var m3uUrl = els.inputM3uUrl.value.trim();
            if (!m3uUrl) {
                showToast('Enter an M3U playlist URL first');
                return;
            }
            try { global.localStorage.setItem(SAVED_M3U_KEY, m3uUrl); } catch (e) {}
            showToast('Fetching M3U playlist...');
            fetchTextUrl(m3uUrl, function (txt, err) {
                if (err || !txt) {
                    showToast('Failed to load M3U: ' + (err || 'Empty response'));
                    return;
                }
                parseAndRenderM3U(txt, 'Remote M3U');
            });
        });

        byId('btn-demo-m3u').addEventListener('click', function () {
            var demoM3u = '#EXTM3U\n' +
                '#EXTINF:-1 group-title="Open Cinema",Big Buck Bunny (1080p)\n' +
                'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4\n' +
                '#EXTINF:-1 group-title="Open Cinema",Sintel (HD Cinema)\n' +
                'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/Sintel.mp4\n' +
                '#EXTINF:-1 group-title="Open Cinema",Tears of Steel (VFX Showcase)\n' +
                'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4\n' +
                '#EXTINF:-1 group-title="Open Cinema",Elephants Dream\n' +
                'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ElephantsDream.mp4\n';
            parseAndRenderM3U(demoM3u, 'Open Cinema Demo');
        });

        els.btnCycleBuffer.addEventListener('click', function () {
            var info = engine.cycleBufferProfile();
            els.btnCycleBuffer.textContent = 'Buffer Profile: ' + info.label;
            els.railBufferMode.textContent = 'Buffer: ' + info.label;
            showToast('Buffer set to ' + info.label);
        });
        byId('btn-release-hw').addEventListener('click', function () {
            engine.releaseHardware();
            showToast('Hardware decoder handles flushed');
        });
        byId('btn-exit-tv-app').addEventListener('click', function () {
            global.TizenBridge.exitApp(cleanShutdown);
        });

        byId('osd-rew').addEventListener('click', function () { engine.seekRelative(-10000); showOsd(); });
        els.osdPlayPause.addEventListener('click', function () { engine.togglePlayPause(); showOsd(); });
        byId('osd-ff').addEventListener('click', function () { engine.seekRelative(10000); showOsd(); });
        byId('osd-audio').addEventListener('click', function () { showToast('Audio: ' + engine.cycleAudioTrack()); showOsd(); });
        byId('osd-subs').addEventListener('click', function () { showToast('Subtitles: ' + engine.cycleSubtitleTrack()); showOsd(); });
        byId('osd-sub-minus').addEventListener('click', function () {
            var off = engine.adjustSubtitleOffset(-500);
            showToast('Subtitle Offset: ' + (off / 1000).toFixed(1) + 's');
            showOsd();
        });
        byId('osd-sub-plus').addEventListener('click', function () {
            var off = engine.adjustSubtitleOffset(500);
            showToast('Subtitle Offset: ' + (off / 1000).toFixed(1) + 's');
            showOsd();
        });
        byId('osd-aspect').addEventListener('click', function () { showToast('Aspect: ' + engine.cycleDisplayMode()); showOsd(); });
        els.osdSpeed.addEventListener('click', function () {
            var spd = engine.cycleSpeed();
            els.osdSpeed.textContent = spd;
            showToast('Speed: ' + spd);
            showOsd();
        });
        byId('osd-stop').addEventListener('click', stopMediaPlayback);

        els.osdProgressTrack.addEventListener('click', function (ev) {
            if (engine.durationMs <= 0) return;
            var rect = els.osdProgressTrack.getBoundingClientRect();
            var ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
            var targetMs = Math.round(ratio * engine.durationMs);
            engine.seekToMs(targetMs);
            showOsd();
        });

        document.addEventListener('mousemove', function () {
            if (state.isPlayingMode) showOsd();
        });

        document.addEventListener('keydown', handleKeyDown);

        document.addEventListener('visibilitychange', function () {
            if (document.hidden && state.isPlayingMode) {
                stopMediaPlayback();
            }
        });
        global.addEventListener('pagehide', cleanShutdown);
        global.addEventListener('beforeunload', cleanShutdown);

        setTvFocus(byId('nav-cast'));
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})(window);
