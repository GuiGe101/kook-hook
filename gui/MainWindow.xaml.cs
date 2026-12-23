using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Windows;
using System.Windows.Media;

namespace KookHook;

public partial class MainWindow : Window
{
    private static readonly Brush IdleBrush = new SolidColorBrush(Color.FromRgb(0x6B, 0x72, 0x80));
    private static readonly Brush OkBrush = new SolidColorBrush(Color.FromRgb(0x4A, 0xC3, 0x7A));
    private static readonly Brush WarnBrush = new SolidColorBrush(Color.FromRgb(0xE0, 0xA0, 0x3E));
    private static readonly Brush ErrBrush = new SolidColorBrush(Color.FromRgb(0xE0, 0x5B, 0x5B));

    private KookInstall? _install;

    public MainWindow()
    {
        InitializeComponent();
        Loaded += (_, _) => RefreshState();
    }

    private void Append(string text)
    {
        LogText.Text += (LogText.Text.Length > 0 ? "\n" : "") + text;
        LogScroll.ScrollToEnd();
    }

    private void SetStatus(string text, Brush brush)
    {
        StatusText.Text = text;
        StatusDot.Fill = brush;
    }

    private void RefreshState()
    {
        _install = KookLocator.Find();

        if (_install is null)
        {
            VersionText.Text = "—";
            PathText.Text = "没有找到 KOOK 客户端";
            SetStatus("未检测到 KOOK", ErrBrush);
            InjectButton.IsEnabled = false;
            RestoreButton.IsEnabled = false;
            Append("没有找到本机的 KOOK 客户端。");
            return;
        }

        VersionText.Text = _install.Version + (KookLocator.IsSupported(_install.Version) ? "" : "  （未验证的版本）");
        PathText.Text = _install.AppDir;

        var injected = Injector.IsInjected(_install);
        var running = KookLocator.IsRunning();

        if (injected) SetStatus(running ? "已注入 · KOOK 运行中" : "已注入 · KOOK 未运行", OkBrush);
        else SetStatus(running ? "原版 · KOOK 运行中" : "原版 · KOOK 未运行", IdleBrush);

        InjectButton.IsEnabled = !injected;
        RestoreButton.IsEnabled = Injector.HasBackup(_install);

        Append($"已定位 KOOK {_install.Version}");
    }

    private static byte[] LoadLoader()
    {
        var asm = Assembly.GetExecutingAssembly();
        using var stream = asm.GetManifestResourceStream("kook-hook.js")
                           ?? throw new InvalidOperationException("内置 loader 资源缺失");
        using var ms = new MemoryStream();
        stream.CopyTo(ms);
        return ms.ToArray();
    }

    private async void OnInject(object sender, RoutedEventArgs e)
    {
        if (_install is null) return;

        if (KookLocator.IsRunning())
        {
            MessageBox.Show(this,
                "KOOK 正在运行，文件被占用。\n\n请先完全退出 KOOK（托盘图标也要退出），再重试。",
                "需要关闭 KOOK", MessageBoxButton.OK, MessageBoxImage.Warning);
            return;
        }

        InjectButton.IsEnabled = false;
        try
        {
            Append("正在注入…");
            var loader = LoadLoader();
            var result = await Task.Run(() => Injector.Inject(_install, loader));

            Append($"注入完成：loader {result.LoaderBytes} 字节");
            Append($"  asar {result.AsarBefore} → {result.AsarAfter} 字节");
            if (result.CreatedBackup) Append($"  备份 {_install.BackupPath}");
            Append("重新打开 KOOK，在 设置 → 应用设置 里就能看到「自定义状态」。");

            SetStatus("已注入", OkBrush);
        }
        catch (Exception ex)
        {
            Append($"注入失败：{ex.Message}");
            SetStatus("注入失败", ErrBrush);
            MessageBox.Show(this, $"注入失败：\n\n{ex.Message}", "失败",
                MessageBoxButton.OK, MessageBoxImage.Error);
        }
        finally
        {
            RefreshButtons();
        }
    }

    private async void OnRestore(object sender, RoutedEventArgs e)
    {
        if (_install is null) return;

        var confirm = MessageBox.Show(this,
            "将执行：\n\n" +
            "1. 在 KOOK 内部清除账号上的「正在玩 / 正在听」\n" +
            "2. 等你关闭 KOOK 后，把 app.asar 恢复成官方原版\n" +
            "3. 删除备份和注入痕迹\n\n" +
            "第 1 步清除失败会中止还原——先把账号清干净，再换文件。\n\n确定还原？",
            "确认还原", MessageBoxButton.YesNo, MessageBoxImage.Question);
        if (confirm != MessageBoxResult.Yes) return;

        InjectButton.IsEnabled = false;
        RestoreButton.IsEnabled = false;
        try
        {
            var proceed = await ClearActivityThroughClientAsync();
            if (!proceed)
            {
                Append("已取消还原。");
                return;
            }

            if (!await WaitForKookExitAsync()) return;

            Append("正在还原文件…");
            var result = await Task.Run(() => Injector.Restore(_install!));
            var traces = Injector.CleanTraces();

            Append($"已还原为原版：asar {result.AsarBytes} 字节");
            Append(result.BackupRemoved ? "  备份已删除" : "  备份删除失败，请手动删除");
            if (traces.Count > 0) Append($"  痕迹清理：{string.Join(", ", traces)}");
            Append("账号状态已清除，客户端已回到原版。");

            SetStatus("原版", IdleBrush);
        }
        catch (Exception ex)
        {
            Append($"还原失败：{ex.Message}");
            MessageBox.Show(this, $"还原失败：\n\n{ex.Message}", "失败",
                MessageBoxButton.OK, MessageBoxImage.Error);
        }
        finally
        {
            RefreshButtons();
        }
    }

    /// <summary>
    /// Ask the loader (inside the running client) to clear the account activity.
    /// Returns false when the user cancelled.
    /// </summary>
    private async Task<bool> ClearActivityThroughClientAsync()
    {
        if (_install is null) return false;

        if (!KookLocator.IsRunning())
        {
            var answer = MessageBox.Show(this,
                "清除账号状态需要在 KOOK 内部完成，现在 KOOK 没有运行。\n\n" +
                "点「是」我会启动 KOOK，等它加载好后自动清除，然后再请你关闭它。\n" +
                "点「否」取消还原。",
                "需要先打开 KOOK", MessageBoxButton.YesNo, MessageBoxImage.Question);

            if (answer != MessageBoxResult.Yes) return false;

            var stub = Path.Combine(_install.Root, "KOOK.exe");
            if (!File.Exists(stub)) stub = Path.Combine(_install.AppDir, "KOOK.exe");

            Append("正在启动 KOOK…");
            try
            {
                Process.Start(new ProcessStartInfo(stub)
                {
                    WorkingDirectory = _install.Root,
                    UseShellExecute = true,
                });
            }
            catch (Exception ex)
            {
                Append($"启动失败：{ex.Message}");
                return false;
            }

            Append("等待 KOOK 加载（约 15 秒）…");
            for (var i = 0; i < 15; i++)
            {
                await Task.Delay(1000);
                if (KookLocator.IsRunning()) break;
            }
            // Give the loader time to start polling after the window is up.
            await Task.Delay(6000);
        }

        Append("正在请求 KOOK 清除账号状态…");
        using var server = new ControlServer();
        try
        {
            server.Start();
        }
        catch (Exception ex)
        {
            Append($"  无法监听本地端口：{ex.Message}");
            MessageBox.Show(this,
                "无法建立本地控制通道，不能自动清除账号状态。\n\n" +
                "还原已中止。请关闭占用 59778 端口的程序后重试。",
                "无法清除", MessageBoxButton.OK, MessageBoxImage.Error);
            return false;
        }

        var outcome = await server.WaitAsync(TimeSpan.FromSeconds(30));

        if (outcome is null)
        {
            Append("  超时：KOOK 没有响应清除请求");
            MessageBox.Show(this,
                "KOOK 没有响应清除请求，还原已中止。\n\n" +
                "可能原因：\n" +
                "  · KOOK 还没加载完（多等一会儿再试）\n" +
                "  · 客户端当前没有注入（先用「注入」，或手动到设置里关掉总开关）\n\n" +
                "账号状态没有清除，客户端文件也没有改动。",
                "清除超时", MessageBoxButton.OK, MessageBoxImage.Warning);
            return false;
        }

        if (outcome.Ok)
        {
            Append("  账号状态已清除");
        }
        else
        {
            Append($"  清除失败：{outcome.Detail}");
            MessageBox.Show(this,
                $"清除失败：{outcome.Detail}\n\n还原已中止。账号状态仍在，客户端文件没有改动。",
                "清除失败", MessageBoxButton.OK, MessageBoxImage.Error);
            return false;
        }

        return true;
    }

    /// <summary>
    /// Standalone clear, usable while the client is still injected. Exists because
    /// the restore flow's clear can fail (client not loaded yet), and leaving the
    /// status on the server would be worse than not restoring at all.
    /// </summary>
    private async void OnClearActivity(object sender, RoutedEventArgs e)
    {
        if (_install is null)
        {
            MessageBox.Show(this, "先让程序找到 KOOK 客户端。", "没有 KOOK",
                MessageBoxButton.OK, MessageBoxImage.Warning);
            return;
        }

        if (!KookLocator.IsRunning())
        {
            MessageBox.Show(this,
                "清除账号状态需要在 KOOK 内部完成，请先打开 KOOK 并等它加载完。",
                "需要 KOOK 运行", MessageBoxButton.OK, MessageBoxImage.Information);
            return;
        }

        if (!Injector.IsInjected(_install))
        {
            MessageBox.Show(this,
                "当前客户端是官方原版，里面没有可以执行清除的代码。\n\n" +
                "要清除账号状态，需要先「注入」，再点这个按钮。",
                "客户端未注入", MessageBoxButton.OK, MessageBoxImage.Information);
            return;
        }

        ClearButton.IsEnabled = false;
        try
        {
            Append("正在请求 KOOK 清除账号状态…");
            using var server = new ControlServer();
            try
            {
                server.Start();
            }
            catch (Exception ex)
            {
                Append($"  无法监听本地端口：{ex.Message}");
                return;
            }

            var outcome = await server.WaitAsync(TimeSpan.FromSeconds(30));

            if (outcome is null)
            {
                Append("  超时：KOOK 没有响应");
                MessageBox.Show(this,
                    "KOOK 没有响应。可能它还没加载完，或者页面没打开过。\n\n" +
                    "试试：在 KOOK 里打开一次 设置 页面，然后重试。",
                    "清除超时", MessageBoxButton.OK, MessageBoxImage.Warning);
            }
            else if (outcome.Ok)
            {
                Append("  账号状态已清除");
                MessageBox.Show(this, "账号上的「正在玩 / 正在听」已经清除。",
                    "已清除", MessageBoxButton.OK, MessageBoxImage.Information);
            }
            else
            {
                Append($"  清除失败：{outcome.Detail}");
                MessageBox.Show(this, $"清除失败：{outcome.Detail}", "清除失败",
                    MessageBoxButton.OK, MessageBoxImage.Error);
            }
        }
        finally
        {
            ClearButton.IsEnabled = true;
        }
    }

    /// <summary>Wait until KOOK is no longer running so the archive can be replaced.</summary>
    private async Task<bool> WaitForKookExitAsync()
    {
        if (!KookLocator.IsRunning()) return true;

        Append("请关闭 KOOK（托盘图标也要退出），关闭后会自动继续…");
        SetStatus("等待 KOOK 退出", WarnBrush);

        for (var i = 0; i < 180; i++)
        {
            await Task.Delay(1000);
            if (!KookLocator.IsRunning())
            {
                Append("  检测到 KOOK 已退出");
                await Task.Delay(1500);
                return true;
            }
        }

        Append("等待超时：KOOK 仍在运行");
        MessageBox.Show(this,
            "等了 3 分钟 KOOK 还没退出。\n\n请手动完全关闭 KOOK 后重新点「还原」。",
            "等待超时", MessageBoxButton.OK, MessageBoxImage.Warning);
        return false;
    }

    private void RefreshButtons()
    {
        if (_install is null) return;
        var injected = Injector.IsInjected(_install);
        InjectButton.IsEnabled = !injected;
        RestoreButton.IsEnabled = Injector.HasBackup(_install);
        SetStatus(injected ? "已注入" : "原版", injected ? OkBrush : IdleBrush);
    }
}
