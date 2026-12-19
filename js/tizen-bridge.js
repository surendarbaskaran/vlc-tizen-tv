/**
 * VLC Tizen TV - Zero-Lag Hardware & OS Bridge
 * Handles Samsung TV Remote batch key registration, USB storage discovery,
 * UHD panel capability checks, and deterministic resource cleanup on exit.
 */
(function (global) {
    'use strict';

    var REMOTE_KEYS_TO_REGISTER = [
        'MediaPlayPause',
        'MediaPlay',
        'MediaPause',
        'MediaStop',
        'MediaFastForward',
        'MediaRewind',
        'MediaTrackPrevious',
        'MediaTrackNext',
        'ColorF0Red',
        'ColorF1Green',
        'ColorF2Yellow',
        'ColorF3Blue',
        'Info',
        'Caption',
        'ChannelUp',
        'ChannelDown',
        '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'
    ];

    // Normalized key actions across Samsung Tizen Remote + standard keyboard (for testing)
    var KEY_MAP = {
        37: 'LEFT',
        38: 'UP',
        39: 'RIGHT',
        40: 'DOWN',
        13: 'ENTER',
        10009: 'BACK',      // Tizen Return/Back key
        27: 'BACK',         // Escape fallback
        8: 'BACKSPACE',
        10182: 'EXIT',      // Tizen Exit key
        415: 'PLAY',        // MediaPlay
        19: 'PAUSE',        // MediaPause
        10252: 'PLAY_PAUSE',// Samsung MediaPlayPause
        32: 'PLAY_PAUSE',   // Space fallback (when not in input)
        413: 'STOP',        // MediaStop
        412: 'REWIND',      // MediaRewind
        417: 'FF',          // MediaFastForward
        10232: 'PREV',      // MediaTrackPrevious
        10233: 'NEXT',      // MediaTrackNext
        427: 'CH_UP',       // ChannelUp
        428: 'CH_DOWN',     // ChannelDown
        403: 'RED',         // Audio Track
        404: 'GREEN',       // Subtitles
        405: 'YELLOW',      // Aspect Ratio
        406: 'BLUE',        // Speed / Buffer
        457: 'INFO',        // Info overlay
        10221: 'CAPTION',   // Subtitle shortcut
        65: 'RED',          // Keyboard 'A' shortcut (when not typing)
        83: 'GREEN',        // Keyboard 'S' shortcut
        68: 'YELLOW',       // Keyboard 'D' shortcut
        70: 'BLUE',         // Keyboard 'F' shortcut
        73: 'INFO'          // Keyboard 'I' shortcut
    };

    var MEDIA_EXT_RE = /\.(mkv|mp4|m4v|avi|mov|ts|m2ts|mts|webm|wmv|flv|mpg|mpeg|3gp|mp3|flac|wav|aac|ogg|m4a)$/i;
    var PLAYLIST_EXT_RE = /\.(m3u|m3u8)$/i;
    var SUBTITLE_EXT_RE = /\.(srt|vtt|smi|ass|ssa)$/i;

    var TizenBridge = {
        isTizen: typeof global.tizen !== 'undefined',
        hasAVPlay: !!(global.webapis && global.webapis.avplay),
        isUhdSupported: false,
        modelCode: 'Browser / Simulator',
        firmware: 'Web Runtime',
        storageListenerId: null,

        init: function () {
            this.isTizen = typeof global.tizen !== 'undefined';
            this.hasAVPlay = !!(global.webapis && global.webapis.avplay);

            if (this.isTizen && global.tizen.tvinputdevice) {
                try {
                    if (typeof global.tizen.tvinputdevice.registerKeyBatch === 'function') {
                        global.tizen.tvinputdevice.registerKeyBatch(REMOTE_KEYS_TO_REGISTER);
                    } else {
                        for (var i = 0; i < REMOTE_KEYS_TO_REGISTER.length; i++) {
                            try {
                                global.tizen.tvinputdevice.registerKey(REMOTE_KEYS_TO_REGISTER[i]);
                            } catch (ignoreKeyErr) {}
                        }
                    }
                } catch (err) {
                    // Continue silently if unsupported key on specific remote model
                }
            }

            if (global.webapis && global.webapis.productinfo) {
                try {
                    if (typeof global.webapis.productinfo.isUdPanelSupported === 'function') {
                        this.isUhdSupported = !!global.webapis.productinfo.isUdPanelSupported();
                    }
                    if (typeof global.webapis.productinfo.getRealModel === 'function') {
                        this.modelCode = global.webapis.productinfo.getRealModel() || 'Samsung Tizen TV';
                    } else if (typeof global.webapis.productinfo.getModelCode === 'function') {
                        this.modelCode = global.webapis.productinfo.getModelCode() || 'Samsung Tizen TV';
                    }
                    if (typeof global.webapis.productinfo.getFirmware === 'function') {
                        this.firmware = global.webapis.productinfo.getFirmware() || 'Tizen OS';
                    }
                } catch (e) {}
            }
        },

        translateKey: function (keyCode, isInputFocused) {
            if (isInputFocused) {
                if (keyCode === 10009 || keyCode === 27) return 'BACK';
                if (keyCode === 37) return 'LEFT';
                if (keyCode === 38) return 'UP';
                if (keyCode === 39) return 'RIGHT';
                if (keyCode === 40) return 'DOWN';
                if (keyCode === 13) return 'ENTER';
                return null;
            }
            return KEY_MAP[keyCode] || null;
        },

        exitApp: function (cleanupFn) {
            if (typeof cleanupFn === 'function') {
                try { cleanupFn(); } catch (e) {}
            }
            if (this.storageListenerId !== null && this.isTizen && global.tizen.filesystem) {
                try {
                    global.tizen.filesystem.removeStorageStateChangeListener(this.storageListenerId);
                } catch (e) {}
                this.storageListenerId = null;
            }
            if (this.isTizen && global.tizen.application) {
                try {
                    global.tizen.application.getCurrentApplication().exit();
                } catch (e) {}
            }
        },

        watchUsbChanges: function (onChange) {
            if (!this.isTizen || !global.tizen.filesystem) return;
            try {
                this.storageListenerId = global.tizen.filesystem.addStorageStateChangeListener(function () {
                    if (typeof onChange === 'function') onChange();
                });
            } catch (e) {}
        },

        listUsbStorages: function (callback) {
            if (!this.isTizen || !global.tizen.filesystem) {
                callback([], 'USB direct access activates automatically when installed on your Samsung TV.');
                return;
            }

            try {
                global.tizen.filesystem.listStorages(function (storages) {
                    var usbList = [];
                    for (var i = 0; i < storages.length; i++) {
                        var s = storages[i];
                        var isRemovable = s.type === 'EXTERNAL' || /^removable/i.test(s.label) || /^usb/i.test(s.label);
                        if (isRemovable && s.state === 'MOUNTED') {
                            usbList.push({
                                label: s.label,
                                displayName: 'USB Drive (' + s.label + ')',
                                state: s.state
                            });
                        }
                    }
                    // Fallback probe for older 2016 Tizen 2.4 models that mount under 'removable2'
                    if (usbList.length === 0) {
                        try {
                            global.tizen.filesystem.resolve('removable2', function () {
                                callback([{ label: 'removable2', displayName: 'USB Drive (removable2)', state: 'MOUNTED' }], null);
                            }, function () {
                                callback([], null);
                            }, 'r');
                            return;
                        } catch (ignoreFallback) {}
                    }
                    callback(usbList, null);
                }, function (err) {
                    callback([], err && err.message ? err.message : 'Unable to query USB storage.');
                });
            } catch (err) {
                callback([], err && err.message ? err.message : 'Filesystem API unavailable.');
            }
        },

        browseDirectory: function (virtualPath, callback) {
            if (!this.isTizen || !global.tizen.filesystem) {
                callback([], 'Tizen Filesystem API not present in browser preview.');
                return;
            }

            try {
                global.tizen.filesystem.resolve(virtualPath, function (dirHandle) {
                    dirHandle.listFiles(function (files) {
                        var dirs = [];
                        var mediaItems = [];
                        var subLookup = {};

                        // First pass: index subtitle files by lowercase base filename
                        for (var i = 0; i < files.length; i++) {
                            var f = files[i];
                            if (!f.isDirectory && SUBTITLE_EXT_RE.test(f.name)) {
                                var base = f.name.replace(/\.[^.]+$/, '').toLowerCase();
                                subLookup[base] = {
                                    name: f.name,
                                    virtualPath: f.fullPath,
                                    uri: typeof f.toURI === 'function' ? f.toURI() : f.fullPath
                                };
                            }
                        }

                        // Second pass: collect directories, media files, and playlists
                        for (var j = 0; j < files.length; j++) {
                            var item = files[j];
                            if (item.name && item.name.charAt(0) === '.') continue;

                            if (item.isDirectory) {
                                dirs.push({
                                    kind: 'dir',
                                    name: item.name,
                                    virtualPath: item.fullPath,
                                    size: 0
                                });
                            } else if (PLAYLIST_EXT_RE.test(item.name)) {
                                mediaItems.push({
                                    kind: 'playlist',
                                    name: item.name,
                                    virtualPath: item.fullPath,
                                    uri: typeof item.toURI === 'function' ? item.toURI() : item.fullPath,
                                    size: item.fileSize || 0
                                });
                            } else if (MEDIA_EXT_RE.test(item.name)) {
                                var mediaBase = item.name.replace(/\.[^.]+$/, '').toLowerCase();
                                mediaItems.push({
                                    kind: 'media',
                                    name: item.name,
                                    virtualPath: item.fullPath,
                                    uri: typeof item.toURI === 'function' ? item.toURI() : item.fullPath,
                                    size: item.fileSize || 0,
                                    sidecarSub: subLookup[mediaBase] || null
                                });
                            }
                        }

                        dirs.sort(function (a, b) { return a.name.localeCompare(b.name); });
                        mediaItems.sort(function (a, b) { return a.name.localeCompare(b.name); });
                        callback(dirs.concat(mediaItems), null);
                    }, function (err) {
                        callback([], err && err.message ? err.message : 'Cannot list folder contents.');
                    });
                }, function (err) {
                    callback([], err && err.message ? err.message : 'Cannot open path: ' + virtualPath);
                }, 'r');
            } catch (e) {
                callback([], e && e.message ? e.message : 'Directory read failed.');
            }
        },

        readTextFile: function (virtualPath, callback) {
            if (!this.isTizen || !global.tizen.filesystem) {
                callback(null, 'Not running on Tizen filesystem.');
                return;
            }
            try {
                global.tizen.filesystem.resolve(virtualPath, function (fileHandle) {
                    fileHandle.readAsText(function (contents) {
                        callback(contents, null);
                    }, function (err) {
                        callback(null, err && err.message ? err.message : 'Read error');
                    }, 'UTF-8');
                }, function (err) {
                    callback(null, err && err.message ? err.message : 'Resolve error');
                }, 'r');
            } catch (e) {
                callback(null, e && e.message ? e.message : 'File read exception');
            }
        }
    };

    global.TizenBridge = TizenBridge;
})(window);
