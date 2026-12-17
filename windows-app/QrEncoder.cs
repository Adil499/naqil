using System;
using System.Collections.Generic;
using System.Text;

namespace NaqilDesktop
{
    /// <summary>
    /// Minimal ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level L, Versions 1..6 up to 134 UTF-8 bytes).
    /// Produces crisp standalone SVG for LAN/HTTPS pairing URLs.
    /// </summary>
    internal static class QrEncoder
    {
        // Version 1..6 Byte-mode Level L parameters: { version, size, dataCodewords, ecCodewordsPerBlock, numBlocks }
        private static readonly int[][] VersionParams = new[]
        {
            new[] { 1, 21,  19,  7, 1 },
            new[] { 2, 25,  34, 10, 1 },
            new[] { 3, 29,  55, 15, 1 },
            new[] { 4, 33,  80, 20, 1 },
            new[] { 5, 37, 108, 26, 1 },
            new[] { 6, 41, 136, 18, 2 },
        };

        private static readonly int[][] AlignmentCenters = new[]
        {
            new int[0],
            new[] { 6, 18 },
            new[] { 6, 22 },
            new[] { 6, 26 },
            new[] { 6, 30 },
            new[] { 6, 34 },
        };

        public static string ToSvg(string text, int pixelSize = 240, int quietZone = 2)
        {
            bool[,] modules = Encode(text);
            int n = modules.GetLength(0);
            int total = n + quietZone * 2;
            var sb = new StringBuilder(total * total * 4);
            sb.Append("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 ");
            sb.Append(total).Append(' ').Append(total)
              .Append("\" width=\"").Append(pixelSize).Append("\" height=\"").Append(pixelSize)
              .Append("\" shape-rendering=\"crispEdges\">");
            sb.Append("<rect width=\"100%\" height=\"100%\" fill=\"#FFFFFF\"/>");
            sb.Append("<path fill=\"#0A0A0A\" d=\"");
            for (int y = 0; y < n; y++)
            {
                for (int x = 0; x < n; x++)
                {
                    if (modules[y, x])
                    {
                        sb.Append('M').Append(x + quietZone).Append(',').Append(y + quietZone).Append("h1v1h-1z");
                    }
                }
            }
            sb.Append("\"/></svg>");
            return sb.ToString();
        }

        public static bool[,] Encode(string text)
        {
            byte[] payload = Encoding.UTF8.GetBytes(text ?? "");
            int[] vp = null;
            for (int i = 0; i < VersionParams.Length; i++)
            {
                // 4 bits mode + 8 bits length + payload*8 <= dataCodewords*8
                int maxPayloadBytes = VersionParams[i][2] - 2;
                if (payload.Length <= maxPayloadBytes)
                {
                    vp = VersionParams[i];
                    break;
                }
            }
            if (vp == null) throw new ArgumentException("QR payload too long (max 134 bytes).");

            int version = vp[0];
            int size = vp[1];
            int totalDataCw = vp[2];
            int ecPerBlock = vp[3];
            int numBlocks = vp[4];

            // Build bit stream: Mode 0100 (Byte) + 8-bit count + data bytes + terminator + pad bytes
            var bits = new List<bool>(totalDataCw * 8);
            AppendBits(bits, 0x4, 4);
            AppendBits(bits, payload.Length, 8);
            for (int i = 0; i < payload.Length; i++)
                AppendBits(bits, payload[i], 8);

            int totalDataBits = totalDataCw * 8;
            int terminator = Math.Min(4, totalDataBits - bits.Count);
            AppendBits(bits, 0, terminator);
            while (bits.Count % 8 != 0) bits.Add(false);

            byte[] dataBytes = new byte[totalDataCw];
            int byteCount = bits.Count / 8;
            for (int i = 0; i < byteCount; i++)
            {
                int val = 0;
                for (int b = 0; b < 8; b++)
                    val = (val << 1) | (bits[i * 8 + b] ? 1 : 0);
                dataBytes[i] = (byte)val;
            }
            byte[] pad = { 0xEC, 0x11 };
            for (int i = byteCount; i < totalDataCw; i++)
                dataBytes[i] = pad[(i - byteCount) % 2];

            // Split into blocks, compute Reed-Solomon EC, interleave
            int blockDataLen = totalDataCw / numBlocks;
            var dataBlocks = new byte[numBlocks][];
            var ecBlocks = new byte[numBlocks][];
            byte[] genPoly = ReedSolomonGenerator(ecPerBlock);

            for (int b = 0; b < numBlocks; b++)
            {
                dataBlocks[b] = new byte[blockDataLen];
                Array.Copy(dataBytes, b * blockDataLen, dataBlocks[b], 0, blockDataLen);
                ecBlocks[b] = ReedSolomonRemainder(dataBlocks[b], genPoly);
            }

            var finalCodewords = new List<byte>(totalDataCw + ecPerBlock * numBlocks);
            for (int i = 0; i < blockDataLen; i++)
                for (int b = 0; b < numBlocks; b++)
                    finalCodewords.Add(dataBlocks[b][i]);
            for (int i = 0; i < ecPerBlock; i++)
                for (int b = 0; b < numBlocks; b++)
                    finalCodewords.Add(ecBlocks[b][i]);

            // Place function patterns & reserve format areas
            bool[,] grid = new bool[size, size];
            bool[,] isFunc = new bool[size, size];

            DrawFinder(grid, isFunc, 0, 0);
            DrawFinder(grid, isFunc, size - 7, 0);
            DrawFinder(grid, isFunc, 0, size - 7);

            // Timing patterns
            for (int i = 8; i < size - 8; i++)
            {
                bool dark = (i % 2 == 0);
                SetFunc(grid, isFunc, i, 6, dark);
                SetFunc(grid, isFunc, 6, i, dark);
            }

            // Alignment patterns
            int[] centers = AlignmentCenters[version - 1];
            for (int i = 0; i < centers.Length; i++)
            {
                for (int j = 0; j < centers.Length; j++)
                {
                    int cx = centers[i], cy = centers[j];
                    if ((cx == 6 && cy == 6) || (cx == 6 && cy == size - 7) || (cx == size - 7 && cy == 6))
                        continue;
                    DrawAlignment(grid, isFunc, cx, cy);
                }
            }

            // Reserve format info & dark module
            ReserveFormatArea(grid, isFunc, size);

            // Place data bits in zigzag
            int bitIdx = 0;
            int totalBits = finalCodewords.Count * 8;
            bool upward = true;
            for (int right = size - 1; right >= 1; right -= 2)
            {
                if (right == 6) right = 5;
                for (int vert = 0; vert < size; vert++)
                {
                    int y = upward ? (size - 1 - vert) : vert;
                    for (int col = 0; col < 2; col++)
                    {
                        int x = right - col;
                        if (isFunc[y, x]) continue;
                        bool dark = false;
                        if (bitIdx < totalBits)
                        {
                            dark = ((finalCodewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1) != 0;
                            bitIdx++;
                        }
                        grid[y, x] = dark;
                    }
                }
                upward = !upward;
            }

            // Evaluate mask 0..7 and select lowest penalty
            int bestMask = 0;
            int bestPenalty = int.MaxValue;
            bool[,] bestGrid = null;

            for (int mask = 0; mask < 8; mask++)
            {
                bool[,] candidate = (bool[,])grid.Clone();
                ApplyMask(candidate, isFunc, size, mask);
                DrawFormatBits(candidate, size, mask);
                int penalty = ComputePenalty(candidate, size);
                if (penalty < bestPenalty)
                {
                    bestPenalty = penalty;
                    bestMask = mask;
                    bestGrid = candidate;
                }
            }

            return bestGrid;
        }

        private static void AppendBits(List<bool> bits, int val, int len)
        {
            for (int i = len - 1; i >= 0; i--)
                bits.Add(((val >> i) & 1) != 0);
        }

        private static void SetFunc(bool[,] grid, bool[,] isFunc, int x, int y, bool dark)
        {
            if (x < 0 || y < 0 || x >= grid.GetLength(0) || y >= grid.GetLength(0)) return;
            grid[y, x] = dark;
            isFunc[y, x] = true;
        }

        private static void DrawFinder(bool[,] grid, bool[,] isFunc, int ox, int oy)
        {
            for (int dy = -1; dy <= 7; dy++)
            {
                for (int dx = -1; dx <= 7; dx++)
                {
                    int x = ox + dx, y = oy + dy;
                    if (x < 0 || y < 0 || x >= grid.GetLength(0) || y >= grid.GetLength(0)) continue;
                    bool dark = (dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6) &&
                                (dx == 0 || dx == 6 || dy == 0 || dy == 6 || (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4));
                    SetFunc(grid, isFunc, x, y, dark);
                }
            }
        }

        private static void DrawAlignment(bool[,] grid, bool[,] isFunc, int cx, int cy)
        {
            for (int dy = -2; dy <= 2; dy++)
            {
                for (int dx = -2; dx <= 2; dx++)
                {
                    int dist = Math.Max(Math.Abs(dx), Math.Abs(dy));
                    SetFunc(grid, isFunc, cx + dx, cy + dy, dist != 1);
                }
            }
        }

        private static void ReserveFormatArea(bool[,] grid, bool[,] isFunc, int size)
        {
            for (int i = 0; i <= 8; i++)
            {
                if (i != 6)
                {
                    SetFunc(grid, isFunc, i, 8, false);
                    SetFunc(grid, isFunc, 8, i, false);
                }
            }
            for (int i = 0; i < 8; i++)
                SetFunc(grid, isFunc, size - 1 - i, 8, false);
            for (int i = 0; i < 7; i++)
                SetFunc(grid, isFunc, 8, size - 1 - i, false);
            // Dark module
            SetFunc(grid, isFunc, 8, size - 8, true);
        }

        private static void DrawFormatBits(bool[,] grid, int size, int mask)
        {
            // ECC Level L = 01
            int data = (1 << 3) | mask;
            int rem = data;
            for (int i = 0; i < 10; i++)
                rem = (rem << 1) ^ (((rem >> 9) & 1) * 0x537);
            int bits = ((data << 10) | rem) ^ 0x5412;

            // Top-left horizontal + vertical
            for (int i = 0; i <= 5; i++) grid[8, i] = ((bits >> (14 - i)) & 1) != 0;
            grid[8, 7] = ((bits >> 8) & 1) != 0;
            grid[8, 8] = ((bits >> 7) & 1) != 0;
            grid[7, 8] = ((bits >> 6) & 1) != 0;
            for (int i = 0; i <= 5; i++) grid[5 - i, 8] = ((bits >> (5 - i)) & 1) != 0;

            // Bottom-left & top-right copies
            for (int i = 0; i <= 6; i++) grid[size - 1 - i, 8] = ((bits >> (14 - i)) & 1) != 0;
            for (int i = 0; i <= 7; i++) grid[8, size - 8 + i] = ((bits >> (7 - i)) & 1) != 0;
        }

        private static void ApplyMask(bool[,] grid, bool[,] isFunc, int size, int mask)
        {
            for (int y = 0; y < size; y++)
            {
                for (int x = 0; x < size; x++)
                {
                    if (isFunc[y, x]) continue;
                    bool invert = false;
                    switch (mask)
                    {
                        case 0: invert = ((x + y) % 2) == 0; break;
                        case 1: invert = (y % 2) == 0; break;
                        case 2: invert = (x % 3) == 0; break;
                        case 3: invert = ((x + y) % 3) == 0; break;
                        case 4: invert = (((y / 2) + (x / 3)) % 2) == 0; break;
                        case 5: invert = ((x * y) % 2 + (x * y) % 3) == 0; break;
                        case 6: invert = ((((x * y) % 2) + ((x * y) % 3)) % 2) == 0; break;
                        case 7: invert = ((((x + y) % 2) + ((x * y) % 3)) % 2) == 0; break;
                    }
                    if (invert) grid[y, x] = !grid[y, x];
                }
            }
        }

        private static int ComputePenalty(bool[,] g, int n)
        {
            int penalty = 0;
            // Rule 1: runs of 5+ in rows & cols
            for (int y = 0; y < n; y++)
            {
                int run = 1;
                for (int x = 1; x < n; x++)
                {
                    if (g[y, x] == g[y, x - 1]) run++;
                    else { if (run >= 5) penalty += 3 + (run - 5); run = 1; }
                }
                if (run >= 5) penalty += 3 + (run - 5);
            }
            for (int x = 0; x < n; x++)
            {
                int run = 1;
                for (int y = 1; y < n; y++)
                {
                    if (g[y, x] == g[y - 1, x]) run++;
                    else { if (run >= 5) penalty += 3 + (run - 5); run = 1; }
                }
                if (run >= 5) penalty += 3 + (run - 5);
            }
            // Rule 2: 2x2 blocks
            for (int y = 0; y < n - 1; y++)
                for (int x = 0; x < n - 1; x++)
                    if (g[y, x] == g[y, x + 1] && g[y, x] == g[y + 1, x] && g[y, x] == g[y + 1, x + 1])
                        penalty += 3;
            return penalty;
        }

        private static byte GfMul(int x, int y)
        {
            int z = 0;
            for (int i = 7; i >= 0; i--)
            {
                z = (z << 1) ^ ((z >> 7) * 0x11D);
                z ^= ((y >> i) & 1) * x;
            }
            return (byte)z;
        }

        private static byte[] ReedSolomonGenerator(int degree)
        {
            byte[] poly = new byte[degree];
            poly[degree - 1] = 1;
            int root = 1;
            for (int i = 0; i < degree; i++)
            {
                for (int j = 0; j < degree; j++)
                {
                    poly[j] = GfMul(poly[j], root);
                    if (j + 1 < degree) poly[j] ^= poly[j + 1];
                }
                root = GfMul(root, 0x02);
            }
            return poly;
        }

        private static byte[] ReedSolomonRemainder(byte[] data, byte[] gen)
        {
            byte[] rem = new byte[gen.Length];
            for (int i = 0; i < data.Length; i++)
            {
                byte factor = (byte)(data[i] ^ rem[0]);
                Array.Copy(rem, 1, rem, 0, rem.Length - 1);
                rem[rem.Length - 1] = 0;
                for (int j = 0; j < gen.Length; j++)
                    rem[j] ^= GfMul(gen[j], factor);
            }
            return rem;
        }
    }
}
