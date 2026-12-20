/**
 * VLC Tizen TV - Multi-Backend Zero-Lag Media Engine (v1.1.0)
 * 1. Primary: Samsung Hardware SoC Decoder (webapis.avplay) -> 0% CPU video decoding, 4K UHD HDR.
 * 2. Automatic Failover: HTML5 <video> if AVPlay rejects TLS/container, or for Phone Wi-Fi Blob Beams.
 * 3. Direct LAN WebRTC MediaStream playback for live phone-to-TV local file casting.
 * Includes binary-searched SRT/VTT subtitle sync with zero-mutation idle ticks.
 */
(function (global) {
    'use strict';

    var BUFFER_PROFILES = {
        low: { playSec: 1, resumeSec: 2, label: 'Zero-Lag Live (1s)' },
        balanced: { playSec: 3, resumeSec: 4, label: 'Balanced HD (3s)' },
        uhd: { playSec: 6, resumeSec: 8, label: '4K High-Bitrate (6s)' }
    };

    var DISPLAY_MODES = [
        { id: 'PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO', css: 'contain', label: 'Original Aspect' },
        { id: 'PLAYER_DISPLAY_MODE_LETTER_BOX', css: 'contain', label: 'Letterbox Fit' },
        { id: 'PLAYER_DISPLAY_MODE_FULL_SCREEN', css: 'fill', label: 'Stretch 16:9' }
    ];

    var PLAYBACK_SPEEDS = [0.5, 1.0, 1.25, 1.5, 2.0];

    function parseTimecodeToMs(tc) {
        var parts = tc.trim().replace(',', '.').split(':');
        var h = 0, m = 0, s = 0;
        if (parts.length === 3) {
            h = parseInt(parts[0], 10) || 0;
            m = parseInt(parts[1], 10) || 0;
            s = parseFloat(parts[2]) || 0;
        } else if (parts.length === 2) {
            m = parseInt(parts[0], 10) || 0;
            s = parseFloat(parts[1]) || 0;
        }
        return Math.round((h * 3600 + m * 60 + s) * 1000);
    }

    function parseSubtitlesText(rawText) {
        if (!rawText) return [];
        var normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        var blocks = normalized.split(/\n\s*\n/);
        var cues = [];
        for (var i = 0; i < blocks.length; i++) {
            var lines = blocks[i].trim().split('\n');
            if (!lines.length) continue;
            var arrowLineIdx = -1;
            for (var k = 0; k < Math.min(lines.length, 3); k++) {
                if (lines[k].indexOf('-->') !== -1) {
                    arrowLineIdx = k;
                    break;
                }
            }
            if (arrowLineIdx === -1) continue;
            var times = lines[arrowLineIdx].split('-->');
            if (times.length < 2) continue;
            var startMs = parseTimecodeToMs(times[0].trim().split(' ')[0]);
            var endMs = parseTimecodeToMs(times[1].trim().split(' ')[0]);
            var text = lines.slice(arrowLineIdx + 1).join('\n').replace(/<[^>]+>/g, '').trim();
            if (text && endMs > startMs) {
                cues.push({ start: startMs, end: endMs, text: text });
            }
        }
        cues.sort(function (a, b) { return a.start - b.start; });
        return cues;
    }

    function findCueBinary(cues, timeMs) {
        var lo = 0;
        var hi = cues.length - 1;
        while (lo <= hi) {
            var mid = (lo + hi) >> 1;
            var c = cues[mid];
            if (timeMs < c.start) {
                hi = mid - 1;
            } else if (timeMs > c.end) {
                lo = mid + 1;
            } else {
                return c.text;
            }
        }
        return '';
    }

    function AVPlayEngine(options) {
        this.videoEl = options.videoElement;
        this.callbacks = options.callbacks || {};
        this.useHardware = !!(global.webapis && global.webapis.avplay);
        this.activeBackend = this.useHardware ? 'avplay' : 'html5'; // 'avplay' | 'html5' | 'webrtc'

        this.state = 'NONE';
        this.currentTimeMs = 0;
        this.durationMs = 0;
        this.currentUrl = '';
        this.pendingResumeMs = 0;
        this.triedHtml5Fallback = false;
        this.bufferProfile = 'balanced';
        this.displayModeIdx = 0;
        this.speedIdx = 1;

        this.audioTracks = [];
        this.activeAudioIdx = 0;
        this.subtitleTracks = [];
        this.activeSubtitleIdx = 0;
        this.subtitleOffsetMs = 0;
        this.externalCues = [];
        this.lastRenderedSubText = '';
        this.videoMeta = { width: 0, height: 0, codec: '' };

        this._bindHtml5Events();
    }

    AVPlayEngine.prototype.getBufferProfileInfo = function () {
        return BUFFER_PROFILES[this.bufferProfile] || BUFFER_PROFILES.balanced;
    };

    AVPlayEngine.prototype.cycleBufferProfile = function () {
        var order = ['low', 'balanced', 'uhd'];
        var next = (order.indexOf(this.bufferProfile) + 1) % order.length;
        this.bufferProfile = order[next];
        return this.getBufferProfileInfo();
    };

    AVPlayEngine.prototype._isUsingHtml5 = function () {
        return this.activeBackend === 'html5' || this.activeBackend === 'webrtc';
    };

    AVPlayEngine.prototype._bindHtml5Events = function () {
        var self = this;
        if (!this.videoEl) return;

        this.videoEl.addEventListener('loadedmetadata', function () {
            if (!self._isUsingHtml5()) return;
            self.durationMs = (self.activeBackend === 'webrtc' || !isFinite(self.videoEl.duration))
                ? 0
                : Math.round(self.videoEl.duration * 1000);
            self.videoMeta = {
                width: self.videoEl.videoWidth || 1920,
                height: self.videoEl.videoHeight || 1080,
                codec: self.activeBackend === 'webrtc' ? 'Wi-Fi WebRTC Direct' : 'HTML5 Decoder'
            };
            if (self.pendingResumeMs > 1000 && self.durationMs > self.pendingResumeMs + 2000) {
                try { self.videoEl.currentTime = self.pendingResumeMs / 1000; } catch (e) {}
                self.pendingResumeMs = 0;
            }
            self._buildFallbackTracks();
            self._emit('onMeta', {
                durationMs: self.durationMs,
                videoMeta: self.videoMeta,
                engine: self.activeBackend === 'webrtc' ? 'Phone Wi-Fi WebRTC' : 'HTML5 Video'
            });
        });

        this.videoEl.addEventListener('playing', function () {
            if (!self._isUsingHtml5()) return;
            self.state = 'PLAYING';
            self._emit('onBufferComplete');
            self._emit('onStateChange', 'PLAYING');
        });

        this.videoEl.addEventListener('pause', function () {
            if (!self._isUsingHtml5()) return;
            if (self.state !== 'STOPPED' && self.state !== 'NONE') {
                self.state = 'PAUSED';
                self._emit('onStateChange', 'PAUSED');
            }
        });

        this.videoEl.addEventListener('waiting', function () {
            if (!self._isUsingHtml5()) return;
            self._emit('onBufferStart');
        });

        this.videoEl.addEventListener('timeupdate', function () {
            if (!self._isUsingHtml5()) return;
            self.currentTimeMs = Math.round((self.videoEl.currentTime || 0) * 1000);
            self._tickExternalSubtitles(self.currentTimeMs);
            self._emit('onTimeUpdate', self.currentTimeMs, self.durationMs);
        });

        this.videoEl.addEventListener('ended', function () {
            if (!self._isUsingHtml5()) return;
            self.state = 'STOPPED';
            self._emit('onEnded');
        });

        this.videoEl.addEventListener('error', function () {
            if (!self._isUsingHtml5() || self.state === 'NONE') return;
            if (!self.currentUrl && self.activeBackend !== 'webrtc') return;
            self.state = 'ERROR';
            var mediaErr = self.videoEl.error;
            var msg = 'Unable to play stream (check network URL or codec support).';
            if (mediaErr && mediaErr.code === 4) {
                msg = 'Unsupported video codec or blocked stream URL.';
            }
            self._emit('onError', msg);
        });
    };

    AVPlayEngine.prototype._buildFallbackTracks = function () {
        this.audioTracks = [{ index: 0, label: 'Track 1 (Default Audio)' }];
        this.activeAudioIdx = 0;
        var subs = [{ kind: 'off', index: -1, label: 'Subtitles Off' }];
        if (this.externalCues.length > 0) {
            subs.push({ kind: 'external', index: 0, label: 'External SRT/VTT (' + this.externalCues.length + ' cues)' });
            this.subtitleTracks = subs;
            this.activeSubtitleIdx = 1;
        } else {
            this.subtitleTracks = subs;
            this.activeSubtitleIdx = 0;
        }
    };

    AVPlayEngine.prototype._emit = function (name, a, b) {
        var fn = this.callbacks[name];
        if (typeof fn === 'function') fn(a, b);
    };

    AVPlayEngine.prototype._tickExternalSubtitles = function (timeMs) {
        var activeSub = this.subtitleTracks[this.activeSubtitleIdx];
        if (!activeSub || activeSub.kind !== 'external' || !this.externalCues.length) {
            if (this.lastRenderedSubText !== '') {
                this.lastRenderedSubText = '';
                this._emit('onSubtitleText', '');
            }
            return;
        }
        var adjusted = timeMs - this.subtitleOffsetMs;
        var cueText = findCueBinary(this.externalCues, adjusted);
        if (cueText !== this.lastRenderedSubText) {
            this.lastRenderedSubText = cueText;
            this._emit('onSubtitleText', cueText);
        }
    };

    AVPlayEngine.prototype.loadExternalSubtitleText = function (rawText, label) {
        var cues = parseSubtitlesText(rawText);
        this.externalCues = cues;
        var filtered = [];
        for (var i = 0; i < this.subtitleTracks.length; i++) {
            if (this.subtitleTracks[i].kind !== 'external') {
                filtered.push(this.subtitleTracks[i]);
            }
        }
        if (filtered.length === 0) {
            filtered.push({ kind: 'off', index: -1, label: 'Subtitles Off' });
        }
        if (cues.length > 0) {
            filtered.push({
                kind: 'external',
                index: 0,
                label: (label || 'External Subtitles') + ' (' + cues.length + ')'
            });
            this.subtitleTracks = filtered;
            this.activeSubtitleIdx = filtered.length - 1;
            if (this.activeBackend === 'avplay' && this.useHardware) {
                try { global.webapis.avplay.setSilentSubtitle(true); } catch (e) {}
            }
        }
        return cues.length;
    };

    AVPlayEngine.prototype.releaseHardware = function () {
        this.state = 'NONE';
        this.currentUrl = '';
        this.lastRenderedSubText = '';
        this._emit('onSubtitleText', '');

        if (this.useHardware && global.webapis && global.webapis.avplay) {
            try {
                var st = global.webapis.avplay.getState();
                if (st !== 'NONE' && st !== 'IDLE') {
                    try { global.webapis.avplay.stop(); } catch (e1) {}
                }
                if (st !== 'NONE') {
                    try { global.webapis.avplay.close(); } catch (e2) {}
                }
            } catch (e) {
                try { global.webapis.avplay.close(); } catch (ignore) {}
            }
        }

        if (this.videoEl) {
            try {
                this.videoEl.pause();
                if (this.videoEl.srcObject) {
                    this.videoEl.srcObject = null;
                }
                this.videoEl.removeAttribute('src');
                this.videoEl.load();
                this.videoEl.style.display = 'none';
            } catch (e) {}
        }
    };

    /* Live WebRTC MediaStream playback from Phone */
    AVPlayEngine.prototype.playMediaStream = function (mediaStream) {
        var self = this;
        this.releaseHardware();
        this.activeBackend = 'webrtc';
        this.currentUrl = 'webrtc://phone-live';
        this.currentTimeMs = 0;
        this.durationMs = 0;
        this.state = 'LOADING';
        this._buildFallbackTracks();
        this._emit('onStateChange', 'LOADING');

        if (!this.videoEl) return;
        this.videoEl.style.display = 'block';
        this.videoEl.style.objectFit = DISPLAY_MODES[this.displayModeIdx].css;
        this.videoEl.srcObject = mediaStream;
        this.videoEl.muted = false;

        var p = this.videoEl.play();
        if (p && typeof p.then === 'function') {
            p.then(function () {
                self.state = 'PLAYING';
                self._emit('onBufferComplete');
                self._emit('onStateChange', 'PLAYING');
            }).catch(function (err) {
                self._emit('onError', 'WebRTC stream playback blocked: ' + (err && err.message ? err.message : err));
            });
        }
    };

    AVPlayEngine.prototype._openViaHtml5 = function (url, resumeMs) {
        var self = this;
        if (!this.videoEl) return;
        this.activeBackend = 'html5';
        this.pendingResumeMs = resumeMs || 0;
        this.videoEl.style.display = 'block';
        this.videoEl.style.objectFit = DISPLAY_MODES[this.displayModeIdx].css;
        if (this.videoEl.srcObject) {
            this.videoEl.srcObject = null;
        }
        this.videoEl.src = url;
        this.videoEl.playbackRate = 1.0;

        var playPromise = this.videoEl.play();
        if (playPromise && typeof playPromise.then === 'function') {
            playPromise.catch(function (err) {
                if (self.state === 'NONE') return;
                self.state = 'ERROR';
                self._emit('onError', err && err.message ? err.message : 'Stream failed to start.');
            });
        }
    };

    AVPlayEngine.prototype._tryFallbackToHtml5 = function (url, resumeMs, reason) {
        if (this.triedHtml5Fallback || !/^https?:\/\//i.test(url)) {
            this.state = 'ERROR';
            this._emit('onError', reason);
            return;
        }
        this.triedHtml5Fallback = true;
        // Release AVPlay cleanly before switching to HTML5 <video>
        if (this.useHardware && global.webapis && global.webapis.avplay) {
            try { global.webapis.avplay.close(); } catch (e) {}
        }
        this._openViaHtml5(url, resumeMs);
    };

    AVPlayEngine.prototype.openAndPlay = function (url, options) {
        options = options || {};
        var self = this;
        var resumeMs = options.resumeMs || 0;

        this.releaseHardware();

        this.currentUrl = url;
        this.currentTimeMs = 0;
        this.durationMs = 0;
        this.speedIdx = 1;
        this.subtitleOffsetMs = 0;
        this.externalCues = [];
        this.triedHtml5Fallback = false;
        this.audioTracks = [{ index: 0, label: 'Default Audio' }];
        this.activeAudioIdx = 0;
        this.subtitleTracks = [{ kind: 'off', index: -1, label: 'Subtitles Off' }];
        this.activeSubtitleIdx = 0;
        this.state = 'LOADING';
        this._emit('onStateChange', 'LOADING');
        this._emit('onBufferStart');

        if (options.subtitleText) {
            this.loadExternalSubtitleText(options.subtitleText, options.subtitleLabel || 'External Sub');
        }

        // Route browser blob: URLs (from Phone Wi-Fi File Beam) or non-AVPlay environments directly to HTML5
        var mustUseHtml5 = !this.useHardware || options.forceHtml5 || /^blob:/i.test(url);
        if (mustUseHtml5) {
            this._openViaHtml5(url, resumeMs);
            return;
        }

        // Hardware Samsung AVPlay Pipeline
        this.activeBackend = 'avplay';
        var avplay = global.webapis.avplay;
        var targetUri = url;
        if (/^file:\/\//i.test(targetUri)) {
            targetUri = targetUri.replace(/^file:\/\//i, '');
        }

        try {
            try {
                avplay.open(targetUri);
            } catch (openFirstErr) {
                avplay.open(url);
            }

            avplay.setListener({
                onbufferingstart: function () {
                    self._emit('onBufferStart');
                },
                onbufferingprogress: function (percent) {
                    self._emit('onBufferProgress', percent);
                },
                onbufferingcomplete: function () {
                    self._emit('onBufferComplete');
                },
                oncurrentplaytime: function (currentTime) {
                    self.currentTimeMs = currentTime || 0;
                    self._tickExternalSubtitles(self.currentTimeMs);
                    self._emit('onTimeUpdate', self.currentTimeMs, self.durationMs);
                },
                onevent: function (eventType, eventData) {
                    self._emit('onAvEvent', eventType, eventData);
                },
                onsubtitlechange: function (duration, text) {
                    var activeSub = self.subtitleTracks[self.activeSubtitleIdx];
                    if (activeSub && activeSub.kind === 'embedded') {
                        var cleaned = (text || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '');
                        if (cleaned !== self.lastRenderedSubText) {
                            self.lastRenderedSubText = cleaned;
                            self._emit('onSubtitleText', cleaned);
                        }
                    }
                },
                onstreamcompleted: function () {
                    self.state = 'STOPPED';
                    self.releaseHardware();
                    self._emit('onEnded');
                },
                onerror: function (eventType) {
                    // If AVPlay fails at start on an HTTP/HTTPS stream, automatically fail over to HTML5 <video>
                    if (self.currentTimeMs < 1000) {
                        self._tryFallbackToHtml5(url, resumeMs, 'Samsung AVPlay Error: ' + eventType);
                    } else {
                        self.state = 'ERROR';
                        self._emit('onError', 'Samsung AVPlay Error: ' + eventType);
                    }
                }
            });

            try {
                avplay.setDisplayRect(0, 0, 1920, 1080);
            } catch (rectErr) {
                try { avplay.setDisplayRect(0, 0, global.innerWidth || 1920, global.innerHeight || 1080); } catch (e) {}
            }

            try {
                avplay.setDisplayMethod(DISPLAY_MODES[this.displayModeIdx].id);
            } catch (e) {}

            if (global.TizenBridge && global.TizenBridge.isUhdSupported) {
                try { avplay.setStreamingProperty('SET_MODE_4K', 'TRUE'); } catch (e) {}
            }

            if (/\.(m3u8|mpd)(\?|$)/i.test(url)) {
                try {
                    avplay.setStreamingProperty('ADAPTIVE_INFO', 'BITRATES=5000~40000000|STARTBITRATE=HIGHEST');
                } catch (e) {}
            }

            var prof = this.getBufferProfileInfo();
            try {
                avplay.setBufferingParam('PLAYER_BUFFER_FOR_PLAY', 'PLAYER_BUFFER_SIZE_IN_SECOND', prof.playSec);
                avplay.setBufferingParam('PLAYER_BUFFER_FOR_RESUME', 'PLAYER_BUFFER_SIZE_IN_SECOND', prof.resumeSec);
            } catch (e) {}

            avplay.prepareAsync(function () {
                if (self.state === 'NONE') return;
                self.durationMs = avplay.getDuration() || 0;
                self._inspectHardwareTracks();

                if (resumeMs > 2000 && self.durationMs > resumeMs + 3000) {
                    try { avplay.seekTo(resumeMs); } catch (e) {}
                }

                try {
                    avplay.play();
                    self.state = 'PLAYING';
                    self._emit('onBufferComplete');
                    self._emit('onStateChange', 'PLAYING');
                    self._emit('onMeta', {
                        durationMs: self.durationMs,
                        videoMeta: self.videoMeta,
                        engine: 'Samsung AVPlay Hardware'
                    });
                } catch (playErr) {
                    self._tryFallbackToHtml5(url, resumeMs, 'AVPlay start error: ' + (playErr.message || playErr));
                }
            }, function (prepErr) {
                self._tryFallbackToHtml5(url, resumeMs, 'Unable to decode via AVPlay (' + (prepErr && prepErr.name ? prepErr.name : prepErr) + ')');
            });
        } catch (err) {
            this._tryFallbackToHtml5(url, resumeMs, 'AVPlay open failed: ' + (err && err.message ? err.message : err));
        }
    };

    AVPlayEngine.prototype._inspectHardwareTracks = function () {
        var avplay = global.webapis.avplay;
        var audio = [];
        var subs = [{ kind: 'off', index: -1, label: 'Subtitles Off' }];
        var vMeta = { width: 0, height: 0, codec: 'HW SoC' };

        try {
            var tracks = avplay.getTotalTrackInfo() || [];
            for (var i = 0; i < tracks.length; i++) {
                var t = tracks[i];
                var idx = parseInt(t.index, 10);
                var info = {};
                if (t.extra_info) {
                    try { info = JSON.parse(t.extra_info); } catch (ignoreJson) {}
                }

                if (t.type === 'AUDIO') {
                    var lang = info.language || info.track_lang || ('Track ' + (audio.length + 1));
                    var ch = info.channels ? (info.channels + 'ch') : '';
                    var acodec = info.fourCC || info.codec || '';
                    var parts = [lang];
                    if (acodec) parts.push(acodec);
                    if (ch) parts.push(ch);
                    audio.push({ index: idx, label: parts.join(' · ') });
                } else if (t.type === 'TEXT') {
                    var slang = info.language || info.track_lang || ('Embedded Sub ' + subs.length);
                    subs.push({ kind: 'embedded', index: idx, label: slang });
                } else if (t.type === 'VIDEO') {
                    vMeta.width = parseInt(info.Width || info.width || 0, 10);
                    vMeta.height = parseInt(info.Height || info.height || 0, 10);
                    vMeta.codec = info.fourCC || info.codec || 'HW Video';
                }
            }
        } catch (e) {}

        if (audio.length === 0) {
            audio.push({ index: 0, label: 'Track 1 (Hardware Audio)' });
        }
        this.audioTracks = audio;
        this.activeAudioIdx = 0;
        this.videoMeta = vMeta;

        if (this.externalCues.length > 0) {
            subs.push({
                kind: 'external',
                index: 0,
                label: 'External SRT/VTT (' + this.externalCues.length + ')'
            });
            this.subtitleTracks = subs;
            this.activeSubtitleIdx = subs.length - 1;
            try { avplay.setSilentSubtitle(true); } catch (e) {}
        } else {
            this.subtitleTracks = subs;
            if (subs.length > 1) {
                this.activeSubtitleIdx = 1;
                try {
                    avplay.setSilentSubtitle(false);
                    avplay.setSelectTrack('TEXT', subs[1].index);
                } catch (e) {}
            } else {
                this.activeSubtitleIdx = 0;
                try { avplay.setSilentSubtitle(true); } catch (e) {}
            }
        }
    };

    AVPlayEngine.prototype.togglePlayPause = function () {
        if (this.state === 'PLAYING') {
            this.pause();
        } else if (this.state === 'PAUSED') {
            this.play();
        }
    };

    AVPlayEngine.prototype.play = function () {
        if (this.activeBackend === 'avplay' && this.useHardware) {
            try {
                var st = global.webapis.avplay.getState();
                if (st === 'PAUSED' || st === 'READY') {
                    global.webapis.avplay.play();
                    this.state = 'PLAYING';
                    this._emit('onStateChange', 'PLAYING');
                }
            } catch (e) {}
        } else if (this.videoEl) {
            try { this.videoEl.play(); } catch (e) {}
        }
    };

    AVPlayEngine.prototype.pause = function () {
        if (this.activeBackend === 'avplay' && this.useHardware) {
            try {
                if (global.webapis.avplay.getState() === 'PLAYING') {
                    global.webapis.avplay.pause();
                    this.state = 'PAUSED';
                    this._emit('onStateChange', 'PAUSED');
                }
            } catch (e) {}
        } else if (this.videoEl) {
            try { this.videoEl.pause(); } catch (e) {}
        }
    };

    AVPlayEngine.prototype.seekToMs = function (targetMs) {
        if (this.durationMs <= 0) return;
        var clamped = Math.max(0, Math.min(this.durationMs - 1000, targetMs));
        if (this.activeBackend === 'avplay' && this.useHardware) {
            try {
                global.webapis.avplay.seekTo(clamped);
                this.currentTimeMs = clamped;
                this._emit('onTimeUpdate', this.currentTimeMs, this.durationMs);
            } catch (e) {}
        } else if (this.videoEl && this.activeBackend === 'html5') {
            try {
                this.videoEl.currentTime = clamped / 1000;
                this.currentTimeMs = clamped;
                this._emit('onTimeUpdate', this.currentTimeMs, this.durationMs);
            } catch (e) {}
        }
    };

    AVPlayEngine.prototype.seekRelative = function (deltaMs) {
        if (this.durationMs <= 0) return;
        var target = Math.max(0, Math.min(this.durationMs - 1000, this.currentTimeMs + deltaMs));
        if (this.activeBackend === 'avplay' && this.useHardware) {
            try {
                var avplay = global.webapis.avplay;
                var st = avplay.getState();
                if (st === 'PLAYING' || st === 'PAUSED' || st === 'READY') {
                    if (deltaMs > 0) avplay.jumpForward(Math.abs(deltaMs));
                    else avplay.jumpBackward(Math.abs(deltaMs));
                    this.currentTimeMs = target;
                    this._emit('onTimeUpdate', this.currentTimeMs, this.durationMs);
                }
            } catch (e) {
                this.seekToMs(target);
            }
        } else {
            this.seekToMs(target);
        }
    };

    AVPlayEngine.prototype.cycleAudioTrack = function () {
        if (this.audioTracks.length <= 1) {
            return this.audioTracks[0] ? this.audioTracks[0].label : 'Single Audio Track';
        }
        this.activeAudioIdx = (this.activeAudioIdx + 1) % this.audioTracks.length;
        var chosen = this.audioTracks[this.activeAudioIdx];
        if (this.activeBackend === 'avplay' && this.useHardware) {
            try { global.webapis.avplay.setSelectTrack('AUDIO', chosen.index); } catch (e) {}
        }
        return chosen.label;
    };

    AVPlayEngine.prototype.cycleSubtitleTrack = function () {
        if (this.subtitleTracks.length <= 1) {
            return 'No Subtitles Loaded';
        }
        this.activeSubtitleIdx = (this.activeSubtitleIdx + 1) % this.subtitleTracks.length;
        var chosen = this.subtitleTracks[this.activeSubtitleIdx];
        this.lastRenderedSubText = '';
        this._emit('onSubtitleText', '');

        if (this.activeBackend === 'avplay' && this.useHardware) {
            var avplay = global.webapis.avplay;
            try {
                if (chosen.kind === 'off' || chosen.kind === 'external') {
                    avplay.setSilentSubtitle(true);
                } else if (chosen.kind === 'embedded') {
                    avplay.setSilentSubtitle(false);
                    avplay.setSelectTrack('TEXT', chosen.index);
                }
            } catch (e) {}
        }
        return chosen.label;
    };

    AVPlayEngine.prototype.adjustSubtitleOffset = function (deltaMs) {
        this.subtitleOffsetMs += deltaMs;
        if (this.activeBackend === 'avplay' && this.useHardware) {
            var chosen = this.subtitleTracks[this.activeSubtitleIdx];
            if (chosen && chosen.kind === 'embedded') {
                try { global.webapis.avplay.setSubtitlePosition(this.subtitleOffsetMs); } catch (e) {}
            }
        }
        return this.subtitleOffsetMs;
    };

    AVPlayEngine.prototype.cycleDisplayMode = function () {
        this.displayModeIdx = (this.displayModeIdx + 1) % DISPLAY_MODES.length;
        var mode = DISPLAY_MODES[this.displayModeIdx];
        if (this.activeBackend === 'avplay' && this.useHardware) {
            try { global.webapis.avplay.setDisplayMethod(mode.id); } catch (e) {}
        } else if (this.videoEl) {
            this.videoEl.style.objectFit = mode.css;
        }
        return mode.label;
    };

    AVPlayEngine.prototype.cycleSpeed = function () {
        if (this.activeBackend === 'webrtc') return '1.0x (Live)';
        this.speedIdx = (this.speedIdx + 1) % PLAYBACK_SPEEDS.length;
        var spd = PLAYBACK_SPEEDS[this.speedIdx];
        if (this.activeBackend === 'avplay' && this.useHardware) {
            try {
                global.webapis.avplay.setSpeed(spd);
            } catch (e) {
                spd = spd > 1 ? 2 : 1;
                this.speedIdx = PLAYBACK_SPEEDS.indexOf(spd);
                try { global.webapis.avplay.setSpeed(spd); } catch (ignore) {}
            }
        } else if (this.videoEl) {
            try { this.videoEl.playbackRate = spd; } catch (e) {}
        }
        return spd + 'x';
    };

    global.AVPlayEngine = AVPlayEngine;
})(window);
