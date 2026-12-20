/**
 * VLC Tizen TV - Zero-Dependency ISO/IEC 18004 QR Code SVG Renderer (Byte Mode, ECC Level L)
 * Supports Versions 1-8 (up to 152 bytes, ideal for pairing URLs).
 * Renders crisp vector SVG with quiet zone — zero external network calls, <4 KB minified.
 */
(function (global) {
    'use strict';

    // Version table for ECC Level L: [totalCodewords, ecCodewordsPerBlock, numBlocks, dataCapacityBytes]
    var VERSION_TABLE = [
        null,
        [26, 7, 1, 17],    // v1 (21x21)
        [44, 10, 1, 32],   // v2 (25x25)
        [70, 15, 1, 53],   // v3 (29x29)
        [100, 20, 1, 78],  // v4 (33x33)
        [134, 26, 1, 106], // v5 (37x37)
        [172, 18, 2, 134], // v6 (41x41)
        [196, 20, 2, 154], // v7 (45x45)
        [242, 24, 2, 192]  // v8 (49x49)
    ];

    var ALIGNMENT_POS = [
        null,
        [],
        [6, 18],
        [6, 22],
        [6, 26],
        [6, 30],
        [6, 34],
        [6, 22, 38],
        [6, 24, 42]
    ];

    // GF(256) exp & log tables (primitive polynomial 0x11d)
    var GF_EXP = new Array(512);
    var GF_LOG = new Array(256);
    (function initGF() {
        var x = 1;
        for (var i = 0; i < 255; i++) {
            GF_EXP[i] = x;
            GF_LOG[x] = i;
            x <<= 1;
            if (x & 0x100) x ^= 0x11d;
        }
        for (var j = 255; j < 512; j++) {
            GF_EXP[j] = GF_EXP[j - 255];
        }
    })();

    function gfMul(a, b) {
        if (a === 0 || b === 0) return 0;
        return GF_EXP[GF_LOG[a] + GF_LOG[b]];
    }

    function rsGeneratorPoly(degree) {
        var poly = [1];
        for (var i = 0; i < degree; i++) {
            var next = new Array(poly.length + 1);
            for (var k = 0; k < next.length; k++) next[k] = 0;
            var root = GF_EXP[i];
            for (var j = 0; j < poly.length; j++) {
                next[j] ^= poly[j];
                next[j + 1] ^= gfMul(poly[j], root);
            }
            poly = next;
        }
        return poly;
    }

    function rsEncode(data, ecLen) {
        var gen = rsGeneratorPoly(ecLen);
        var rem = new Array(ecLen);
        for (var i = 0; i < ecLen; i++) rem[i] = 0;
        for (var d = 0; d < data.length; d++) {
            var factor = data[d] ^ rem[0];
            rem.shift();
            rem.push(0);
            for (var j = 0; j < ecLen; j++) {
                rem[j] ^= gfMul(gen[j + 1], factor);
            }
        }
        return rem;
    }

    function utf8Bytes(str) {
        var out = [];
        for (var i = 0; i < str.length; i++) {
            var c = str.charCodeAt(i);
            if (c < 0x80) {
                out.push(c);
            } else if (c < 0x800) {
                out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
            } else {
                out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
            }
        }
        return out;
    }

    function encodeDataCodewords(bytes) {
        var ver = 1;
        while (ver <= 8 && VERSION_TABLE[ver][3] < bytes.length) ver++;
        if (ver > 8) throw new Error('QR payload too long');

        var spec = VERSION_TABLE[ver];
        var totalCw = spec[0];
        var ecPerBlock = spec[1];
        var numBlocks = spec[2];
        var dataCwCount = totalCw - ecPerBlock * numBlocks;

        var bits = [];
        function pushBits(val, len) {
            for (var i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
        }

        // Byte mode indicator (0100) + 8-bit character count (for versions 1..9)
        pushBits(4, 4);
        pushBits(bytes.length, 8);
        for (var i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

        // Terminator up to 4 zeros
        var maxBits = dataCwCount * 8;
        var term = Math.min(4, maxBits - bits.length);
        pushBits(0, term);
        while (bits.length % 8 !== 0) bits.push(0);

        var dataCw = [];
        for (var b = 0; b < bits.length; b += 8) {
            var byteVal = 0;
            for (var k = 0; k < 8; k++) byteVal = (byteVal << 1) | bits[b + k];
            dataCw.push(byteVal);
        }

        var padToggle = 0;
        while (dataCw.length < dataCwCount) {
            dataCw.push(padToggle % 2 === 0 ? 0xec : 0x11);
            padToggle++;
        }

        // Split into blocks & interleave
        var blockSize = Math.floor(dataCwCount / numBlocks);
        var dataBlocks = [];
        var ecBlocks = [];
        var offset = 0;
        for (var blk = 0; blk < numBlocks; blk++) {
            var len = (blk === numBlocks - 1) ? (dataCwCount - offset) : blockSize;
            var slice = dataCw.slice(offset, offset + len);
            offset += len;
            dataBlocks.push(slice);
            ecBlocks.push(rsEncode(slice, ecPerBlock));
        }

        var finalCw = [];
        var maxDataLen = 0;
        for (var m = 0; m < dataBlocks.length; m++) {
            if (dataBlocks[m].length > maxDataLen) maxDataLen = dataBlocks[m].length;
        }
        for (var c = 0; c < maxDataLen; c++) {
            for (var b1 = 0; b1 < numBlocks; b1++) {
                if (c < dataBlocks[b1].length) finalCw.push(dataBlocks[b1][c]);
            }
        }
        for (var e = 0; e < ecPerBlock; e++) {
            for (var b2 = 0; b2 < numBlocks; b2++) {
                finalCw.push(ecBlocks[b2][e]);
            }
        }

        return { version: ver, codewords: finalCw };
    }

    function buildMatrix(ver, codewords) {
        var size = ver * 4 + 17;
        var modules = [];
        var isFunc = [];
        for (var r = 0; r < size; r++) {
            modules[r] = new Array(size);
            isFunc[r] = new Array(size);
            for (var c = 0; c < size; c++) {
                modules[r][c] = false;
                isFunc[r][c] = false;
            }
        }

        function setFunc(r, c, dark) {
            if (r < 0 || r >= size || c < 0 || c >= size) return;
            modules[r][c] = !!dark;
            isFunc[r][c] = true;
        }

        function drawFinder(topR, leftC) {
            for (var dy = -1; dy <= 7; dy++) {
                for (var dx = -1; dx <= 7; dx++) {
                    var dist = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
                    var dark = (dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6) && (dist !== 2 && dist !== 4);
                    setFunc(topR + dy, leftC + dx, dark);
                }
            }
        }

        drawFinder(0, 0);
        drawFinder(0, size - 7);
        drawFinder(size - 7, 0);

        // Timing patterns
        for (var i = 8; i < size - 8; i++) {
            setFunc(6, i, i % 2 === 0);
            setFunc(i, 6, i % 2 === 0);
        }

        // Alignment patterns
        var align = ALIGNMENT_POS[ver];
        for (var a = 0; a < align.length; a++) {
            for (var b = 0; b < align.length; b++) {
                if ((a === 0 && b === 0) || (a === 0 && b === align.length - 1) || (a === align.length - 1 && b === 0)) {
                    continue;
                }
                var cr = align[a], cc = align[b];
                for (var ay = -2; ay <= 2; ay++) {
                    for (var ax = -2; ax <= 2; ax++) {
                        setFunc(cr + ay, cc + ax, Math.max(Math.abs(ax), Math.abs(ay)) !== 1);
                    }
                }
            }
        }

        // Dark module & reserve format info areas
        setFunc(size - 8, 8, true);
        for (var f = 0; f < 9; f++) {
            if (f !== 6) {
                if (!isFunc[8][f]) setFunc(8, f, false);
                if (!isFunc[f][8]) setFunc(f, 8, false);
            }
        }
        for (var f2 = 0; f2 < 8; f2++) {
            if (!isFunc[8][size - 1 - f2]) setFunc(8, size - 1 - f2, false);
            if (!isFunc[size - 1 - f2][8]) setFunc(size - 1 - f2, 8, false);
        }

        // Version info for ver >= 7
        if (ver >= 7) {
            var rem = ver;
            for (var v = 0; v < 12; v++) rem = (rem << 1) ^ ((rem >> 11) * 0x1f25);
            var vBits = (ver << 12) | rem;
            for (var vb = 0; vb < 18; vb++) {
                var bit = ((vBits >> vb) & 1) !== 0;
                var vr = Math.floor(vb / 3);
                var vc = size - 11 + (vb % 3);
                setFunc(vr, vc, bit);
                setFunc(vc, vr, bit);
            }
        }

        // Zigzag data placement
        var bitIdx = 0;
        var totalBits = codewords.length * 8;
        var upward = true;
        for (var right = size - 1; right >= 1; right -= 2) {
            if (right === 6) right = 5;
            for (var vert = 0; vert < size; vert++) {
                var row = upward ? (size - 1 - vert) : vert;
                for (var j = 0; j < 2; j++) {
                    var col = right - j;
                    if (!isFunc[row][col]) {
                        var darkBit = false;
                        if (bitIdx < totalBits) {
                            darkBit = ((codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1) !== 0;
                            bitIdx++;
                        }
                        // Apply Mask 0: (row + col) % 2 === 0
                        if ((row + col) % 2 === 0) darkBit = !darkBit;
                        modules[row][col] = darkBit;
                    }
                }
            }
            upward = !upward;
        }

        // Write Format Information for ECC Level L (01) + Mask 0 (000)
        // ISO/IEC 18004 Annex C precomputed 15-bit masked value: 0x77c4 (bit 14 is MSB, bit 0 is LSB)
        var formatBits = 0x77c4;
        // Copy 1: around top-left finder (bit 14 at (8,0) .. bit 0 at (0,8))
        var tlCoords = [
            [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
            [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]
        ];
        // Copy 2: bottom-left vertical (bits 14..8) + top-right horizontal (bits 7..0)
        var brCoords = [
            [size - 1, 8], [size - 2, 8], [size - 3, 8], [size - 4, 8],
            [size - 5, 8], [size - 6, 8], [size - 7, 8],
            [8, size - 8], [8, size - 7], [8, size - 6], [8, size - 5],
            [8, size - 4], [8, size - 3], [8, size - 2], [8, size - 1]
        ];
        for (var fi = 0; fi < 15; fi++) {
            var fBit = ((formatBits >> (14 - fi)) & 1) !== 0;
            setFunc(tlCoords[fi][0], tlCoords[fi][1], fBit);
            setFunc(brCoords[fi][0], brCoords[fi][1], fBit);
        }

        return modules;
    }

    function renderSvg(text, pixelSize) {
        pixelSize = pixelSize || 220;
        var encoded = encodeDataCodewords(utf8Bytes(text));
        var matrix = buildMatrix(encoded.version, encoded.codewords);
        var n = matrix.length;
        var quiet = 3;
        var viewSize = n + quiet * 2;
        var pathParts = [];

        for (var r = 0; r < n; r++) {
            for (var c = 0; c < n; c++) {
                if (matrix[r][c]) {
                    pathParts.push('M' + (c + quiet) + ',' + (r + quiet) + 'h1v1h-1z');
                }
            }
        }

        return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + viewSize + ' ' + viewSize + '" ' +
            'width="' + pixelSize + '" height="' + pixelSize + '" shape-rendering="crispEdges" style="border-radius:10px;display:block;">' +
            '<rect width="100%" height="100%" fill="#ffffff"/>' +
            '<path d="' + pathParts.join('') + '" fill="#0b0d12"/>' +
            '</svg>';
    }

    global.QRCodeLite = { renderSvg: renderSvg };
})(window);
