// Generate the KookHook icon (rounded blue square with a white K) as a
// multi-size .ico. Run with: dotnet run --project tools/icongen
// Kept as a tiny console project so it works without extra packages.

using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;

var sizes = new[] { 16, 24, 32, 48, 64, 128, 256 };
var pngs = new List<byte[]>();

// Verification mode: pull the icon actually embedded in an exe.
if (args.Length >= 3 && args[0] == "--extract")
{
    var exePath = args[1];
    var outPng = args[2];
    var count = ExtractIconEx(exePath, -1, null, null, 0);
    Console.WriteLine($"icon groups in exe: {count}");
    if (count <= 0)
    {
        Console.WriteLine("exe 里没有图标资源");
        return;
    }

    var large = new IntPtr[1];
    ExtractIconEx(exePath, 0, large, null, 1);
    if (large[0] == IntPtr.Zero)
    {
        Console.WriteLine("取不到大图标");
        return;
    }

    using var icon = Icon.FromHandle(large[0]);
    using var bmp = icon.ToBitmap();
    bmp.Save(outPng, ImageFormat.Png);
    Console.WriteLine($"extracted {bmp.Width}x{bmp.Height} -> {outPng}");
    return;
}

foreach (var size in sizes)
{
    pngs.Add(Render(size));
}

var outPath = args.Length > 0 ? args[0] : "icon.ico";
WriteIco(outPath, sizes, pngs);
Console.WriteLine($"wrote {outPath} ({new FileInfo(outPath).Length} bytes)");

static byte[] Render(int size)
{
    using var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb);
    using var g = Graphics.FromImage(bmp);
    g.SmoothingMode = SmoothingMode.AntiAlias;
    g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
    g.Clear(Color.Transparent);

    // Rounded square, radius ~22% of the side, matching the window's logo block.
    var pad = size * 0.06f;
    var rect = new RectangleF(pad, pad, size - pad * 2, size - pad * 2);
    var radius = size * 0.22f;

    using var path = RoundRect(rect, radius);
    using var brush = new LinearGradientBrush(
        rect,
        Color.FromArgb(0x4C, 0x9E, 0xEC),
        Color.FromArgb(0x2F, 0x76, 0xC4),
        LinearGradientMode.ForwardDiagonal);
    g.FillPath(brush, path);

    // A soft highlight across the top for a bit of depth.
    using var hi = new LinearGradientBrush(
        new RectangleF(rect.X, rect.Y, rect.Width, rect.Height * 0.55f),
        Color.FromArgb(38, 255, 255, 255),
        Color.FromArgb(0, 255, 255, 255),
        LinearGradientMode.Vertical);
    g.FillPath(hi, path);

    // The K.
    using var family = new FontFamily("Segoe UI");
    using var font = new Font(family, size * 0.62f, FontStyle.Bold, GraphicsUnit.Pixel);
    using var white = new SolidBrush(Color.White);
    using var format = new StringFormat
    {
        Alignment = StringAlignment.Center,
        LineAlignment = StringAlignment.Center,
    };

    // Nudge up slightly: font metrics sit a little low optically.
    var textRect = new RectangleF(0, -size * 0.02f, size, size);
    g.DrawString("K", font, white, textRect, format);

    using var ms = new MemoryStream();
    bmp.Save(ms, ImageFormat.Png);
    return ms.ToArray();
}

static GraphicsPath RoundRect(RectangleF r, float radius)
{
    var d = radius * 2;
    var path = new GraphicsPath();
    path.AddArc(r.X, r.Y, d, d, 180, 90);
    path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
    path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
    path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
    path.CloseFigure();
    return path;
}

static void WriteIco(string path, int[] sizes, List<byte[]> pngs)
{
    using var fs = new FileStream(path, FileMode.Create, FileAccess.Write);
    using var w = new BinaryWriter(fs);

    w.Write((ushort)0);           // reserved
    w.Write((ushort)1);           // type: icon
    w.Write((ushort)sizes.Length); // image count

    var offset = 6 + 16 * sizes.Length;
    for (var i = 0; i < sizes.Length; i++)
    {
        var s = sizes[i];
        w.Write((byte)(s >= 256 ? 0 : s)); // width  (0 means 256)
        w.Write((byte)(s >= 256 ? 0 : s)); // height
        w.Write((byte)0);                  // palette colours
        w.Write((byte)0);                  // reserved
        w.Write((ushort)1);                // colour planes
        w.Write((ushort)32);               // bits per pixel
        w.Write(pngs[i].Length);
        w.Write(offset);
        offset += pngs[i].Length;
    }

    foreach (var png in pngs) w.Write(png);
}

[System.Runtime.InteropServices.DllImport("shell32.dll", CharSet = System.Runtime.InteropServices.CharSet.Auto)]
static extern int ExtractIconEx(string file, int index, IntPtr[]? large, IntPtr[]? small, int count);
