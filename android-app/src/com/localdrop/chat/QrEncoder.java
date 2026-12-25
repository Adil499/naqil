package com.localdrop.chat;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * Minimal ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level L, Versions 1..6 up to 134 UTF-8 bytes).
 * Produces crisp standalone SVG for LAN/Hotspot pairing URLs with zero external dependencies.
 */
public final class QrEncoder {
    private static final int[][] VERSION_PARAMS = new int[][] {
        { 1, 21,  19,  7, 1 },
        { 2, 25,  34, 10, 1 },
        { 3, 29,  55, 15, 1 },
        { 4, 33,  80, 20, 1 },
        { 5, 37, 108, 26, 1 },
        { 6, 41, 136, 18, 2 }
    };

    private static final int[][] ALIGNMENT_CENTERS = new int[][] {
        {},
        { 6, 18 },
        { 6, 22 },
        { 6, 26 },
        { 6, 30 },
        { 6, 34 }
    };

    private QrEncoder() {}

    public static String toSvg(String text, int pixelSize, int quietZone) {
        boolean[][] modules = encode(text);
        int n = modules.length;
        int total = n + quietZone * 2;
        StringBuilder sb = new StringBuilder(total * total * 4);
        sb.append("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 ")
          .append(total).append(' ').append(total)
          .append("\" width=\"").append(pixelSize).append("\" height=\"").append(pixelSize)
          .append("\" shape-rendering=\"crispEdges\">")
          .append("<rect width=\"100%\" height=\"100%\" fill=\"#FFFFFF\"/>")
          .append("<path fill=\"#0A0A0A\" d=\"");
        for (int y = 0; y < n; y++) {
            for (int x = 0; x < n; x++) {
                if (modules[y][x]) {
                    sb.append('M').append(x + quietZone).append(',').append(y + quietZone).append("h1v1h-1z");
                }
            }
        }
        sb.append("\"/></svg>");
        return sb.toString();
    }

    public static boolean[][] encode(String text) {
        byte[] payload = (text != null ? text : "").getBytes(StandardCharsets.UTF_8);
        int[] vp = null;
        for (int[] candidate : VERSION_PARAMS) {
            int maxPayloadBytes = candidate[2] - 2;
            if (payload.length <= maxPayloadBytes) {
                vp = candidate;
                break;
            }
        }
        if (vp == null) {
            throw new IllegalArgumentException("QR payload too long (max 134 bytes).");
        }

        int version = vp[0];
        int size = vp[1];
        int totalDataCw = vp[2];
        int ecPerBlock = vp[3];
        int numBlocks = vp[4];

        List<Boolean> bits = new ArrayList<>(totalDataCw * 8);
        appendBits(bits, 0x4, 4);
        appendBits(bits, payload.length, 8);
        for (byte b : payload) {
            appendBits(bits, b & 0xFF, 8);
        }

        int totalDataBits = totalDataCw * 8;
        int terminator = Math.min(4, totalDataBits - bits.size());
        appendBits(bits, 0, terminator);
        while (bits.size() % 8 != 0) {
            bits.add(false);
        }

        byte[] dataBytes = new byte[totalDataCw];
        int byteCount = bits.size() / 8;
        for (int i = 0; i < byteCount; i++) {
            int val = 0;
            for (int b = 0; b < 8; b++) {
                val = (val << 1) | (bits.get(i * 8 + b) ? 1 : 0);
            }
            dataBytes[i] = (byte) val;
        }
        byte[] pad = new byte[] { (byte) 0xEC, 0x11 };
        for (int i = byteCount; i < totalDataCw; i++) {
            dataBytes[i] = pad[(i - byteCount) % 2];
        }

        int blockDataLen = totalDataCw / numBlocks;
        byte[][] dataBlocks = new byte[numBlocks][];
        byte[][] ecBlocks = new byte[numBlocks][];
        byte[] genPoly = reedSolomonGenerator(ecPerBlock);

        for (int b = 0; b < numBlocks; b++) {
            dataBlocks[b] = new byte[blockDataLen];
            System.arraycopy(dataBytes, b * blockDataLen, dataBlocks[b], 0, blockDataLen);
            ecBlocks[b] = reedSolomonRemainder(dataBlocks[b], genPoly);
        }

        byte[] finalCodewords = new byte[totalDataCw + ecPerBlock * numBlocks];
        int idx = 0;
        for (int i = 0; i < blockDataLen; i++) {
            for (int b = 0; b < numBlocks; b++) {
                finalCodewords[idx++] = dataBlocks[b][i];
            }
        }
        for (int i = 0; i < ecPerBlock; i++) {
            for (int b = 0; b < numBlocks; b++) {
                finalCodewords[idx++] = ecBlocks[b][i];
            }
        }

        boolean[][] grid = new boolean[size][size];
        boolean[][] isFunc = new boolean[size][size];

        drawFinder(grid, isFunc, 0, 0);
        drawFinder(grid, isFunc, size - 7, 0);
        drawFinder(grid, isFunc, 0, size - 7);

        for (int i = 8; i < size - 8; i++) {
            boolean dark = (i % 2 == 0);
            setFunc(grid, isFunc, i, 6, dark);
            setFunc(grid, isFunc, 6, i, dark);
        }

        int[] centers = ALIGNMENT_CENTERS[version - 1];
        for (int cx : centers) {
            for (int cy : centers) {
                if ((cx == 6 && cy == 6) || (cx == 6 && cy == size - 7) || (cx == size - 7 && cy == 6)) {
                    continue;
                }
                drawAlignment(grid, isFunc, cx, cy);
            }
        }

        reserveFormatArea(grid, isFunc, size);

        int bitIdx = 0;
        int totalBits = finalCodewords.length * 8;
        boolean upward = true;
        for (int right = size - 1; right >= 1; right -= 2) {
            if (right == 6) right = 5;
            for (int vert = 0; vert < size; vert++) {
                int y = upward ? (size - 1 - vert) : vert;
                for (int col = 0; col < 2; col++) {
                    int x = right - col;
                    if (isFunc[y][x]) continue;
                    boolean dark = false;
                    if (bitIdx < totalBits) {
                        dark = (((finalCodewords[bitIdx >> 3] & 0xFF) >> (7 - (bitIdx & 7))) & 1) != 0;
                        bitIdx++;
                    }
                    grid[y][x] = dark;
                }
            }
            upward = !upward;
        }

        int bestPenalty = Integer.MAX_VALUE;
        boolean[][] bestGrid = null;

        for (int mask = 0; mask < 8; mask++) {
            boolean[][] candidate = cloneGrid(grid);
            applyMask(candidate, isFunc, size, mask);
            drawFormatBits(candidate, size, mask);
            int penalty = computePenalty(candidate, size);
            if (penalty < bestPenalty) {
                bestPenalty = penalty;
                bestGrid = candidate;
            }
        }
        return bestGrid;
    }

    private static boolean[][] cloneGrid(boolean[][] src) {
        boolean[][] out = new boolean[src.length][];
        for (int i = 0; i < src.length; i++) {
            out[i] = src[i].clone();
        }
        return out;
    }

    private static void appendBits(List<Boolean> bits, int val, int len) {
        for (int i = len - 1; i >= 0; i--) {
            bits.add(((val >> i) & 1) != 0);
        }
    }

    private static void setFunc(boolean[][] grid, boolean[][] isFunc, int x, int y, boolean dark) {
        if (x < 0 || y < 0 || x >= grid.length || y >= grid.length) return;
        grid[y][x] = dark;
        isFunc[y][x] = true;
    }

    private static void drawFinder(boolean[][] grid, boolean[][] isFunc, int ox, int oy) {
        for (int dy = -1; dy <= 7; dy++) {
            for (int dx = -1; dx <= 7; dx++) {
                int x = ox + dx;
                int y = oy + dy;
                if (x < 0 || y < 0 || x >= grid.length || y >= grid.length) continue;
                boolean dark = (dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6) &&
                               (dx == 0 || dx == 6 || dy == 0 || dy == 6 || (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4));
                setFunc(grid, isFunc, x, y, dark);
            }
        }
    }

    private static void drawAlignment(boolean[][] grid, boolean[][] isFunc, int cx, int cy) {
        for (int dy = -2; dy <= 2; dy++) {
            for (int dx = -2; dx <= 2; dx++) {
                int dist = Math.max(Math.abs(dx), Math.abs(dy));
                setFunc(grid, isFunc, cx + dx, cy + dy, dist != 1);
            }
        }
    }

    private static void reserveFormatArea(boolean[][] grid, boolean[][] isFunc, int size) {
        for (int i = 0; i <= 8; i++) {
            if (i != 6) {
                setFunc(grid, isFunc, i, 8, false);
                setFunc(grid, isFunc, 8, i, false);
            }
        }
        for (int i = 0; i < 8; i++) {
            setFunc(grid, isFunc, size - 1 - i, 8, false);
        }
        for (int i = 0; i < 7; i++) {
            setFunc(grid, isFunc, 8, size - 1 - i, false);
        }
        setFunc(grid, isFunc, 8, size - 8, true);
    }

    private static void drawFormatBits(boolean[][] grid, int size, int mask) {
        int data = (1 << 3) | mask;
        int rem = data;
        for (int i = 0; i < 10; i++) {
            rem = (rem << 1) ^ (((rem >> 9) & 1) * 0x537);
        }
        int bits = ((data << 10) | rem) ^ 0x5412;

        for (int i = 0; i <= 5; i++) grid[8][i] = ((bits >> (14 - i)) & 1) != 0;
        grid[8][7] = ((bits >> 8) & 1) != 0;
        grid[8][8] = ((bits >> 7) & 1) != 0;
        grid[7][8] = ((bits >> 6) & 1) != 0;
        for (int i = 0; i <= 5; i++) grid[5 - i][8] = ((bits >> (5 - i)) & 1) != 0;

        for (int i = 0; i <= 6; i++) grid[size - 1 - i][8] = ((bits >> (14 - i)) & 1) != 0;
        for (int i = 0; i <= 7; i++) grid[8][size - 8 + i] = ((bits >> (7 - i)) & 1) != 0;
    }

    private static void applyMask(boolean[][] grid, boolean[][] isFunc, int size, int mask) {
        for (int y = 0; y < size; y++) {
            for (int x = 0; x < size; x++) {
                if (isFunc[y][x]) continue;
                boolean invert = false;
                switch (mask) {
                    case 0: invert = ((x + y) % 2) == 0; break;
                    case 1: invert = (y % 2) == 0; break;
                    case 2: invert = (x % 3) == 0; break;
                    case 3: invert = ((x + y) % 3) == 0; break;
                    case 4: invert = (((y / 2) + (x / 3)) % 2) == 0; break;
                    case 5: invert = ((x * y) % 2 + (x * y) % 3) == 0; break;
                    case 6: invert = ((((x * y) % 2) + ((x * y) % 3)) % 2) == 0; break;
                    case 7: invert = ((((x + y) % 2) + ((x * y) % 3)) % 2) == 0; break;
                }
                if (invert) grid[y][x] = !grid[y][x];
            }
        }
    }

    private static int computePenalty(boolean[][] g, int n) {
        int penalty = 0;
        for (int y = 0; y < n; y++) {
            int run = 1;
            for (int x = 1; x < n; x++) {
                if (g[y][x] == g[y][x - 1]) run++;
                else { if (run >= 5) penalty += 3 + (run - 5); run = 1; }
            }
            if (run >= 5) penalty += 3 + (run - 5);
        }
        for (int x = 0; x < n; x++) {
            int run = 1;
            for (int y = 1; y < n; y++) {
                if (g[y][x] == g[y - 1][x]) run++;
                else { if (run >= 5) penalty += 3 + (run - 5); run = 1; }
            }
            if (run >= 5) penalty += 3 + (run - 5);
        }
        for (int y = 0; y < n - 1; y++) {
            for (int x = 0; x < n - 1; x++) {
                if (g[y][x] == g[y][x + 1] && g[y][x] == g[y + 1][x] && g[y][x] == g[y + 1][x + 1]) {
                    penalty += 3;
                }
            }
        }
        return penalty;
    }

    private static byte gfMul(int x, int y) {
        int z = 0;
        for (int i = 7; i >= 0; i--) {
            z = (z << 1) ^ ((z >> 7) * 0x11D);
            z ^= ((y >> i) & 1) * x;
        }
        return (byte) z;
    }

    private static byte[] reedSolomonGenerator(int degree) {
        byte[] poly = new byte[degree];
        poly[degree - 1] = 1;
        int root = 1;
        for (int i = 0; i < degree; i++) {
            for (int j = 0; j < degree; j++) {
                poly[j] = gfMul(poly[j] & 0xFF, root);
                if (j + 1 < degree) poly[j] ^= poly[j + 1];
            }
            root = gfMul(root, 0x02) & 0xFF;
        }
        return poly;
    }

    private static byte[] reedSolomonRemainder(byte[] data, byte[] gen) {
        byte[] rem = new byte[gen.length];
        for (byte datum : data) {
            int factor = (datum ^ rem[0]) & 0xFF;
            System.arraycopy(rem, 1, rem, 0, rem.length - 1);
            rem[rem.length - 1] = 0;
            for (int j = 0; j < gen.length; j++) {
                rem[j] ^= gfMul(gen[j] & 0xFF, factor);
            }
        }
        return rem;
    }
}
