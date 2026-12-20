using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32;

namespace NaqilDesktop
{
    internal sealed class NaqilMainForm : Form
    {
        private const string AutoStartRegPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string AutoStartValueName = "Naqil";
        private const int DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1 = 19;
        private const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        private readonly int _port;
        private readonly EmbeddedNaqilServer _server;
        private readonly int _showWindowMsgId;
        private readonly bool _startMinimized;

        private WebView2 _webView;
        private NotifyIcon _tray;
        private ToolStripMenuItem _autoStartItem;
        private bool _allowExit;
        private bool _shownMinimizeTip;
        private bool _firstShownHandled;

        public NaqilMainForm(int port, EmbeddedNaqilServer server, int showWindowMsgId, bool startMinimized)
        {
            _port = port;
            _server = server;
            _showWindowMsgId = showWindowMsgId;
            _startMinimized = startMinimized;

            Text = "ناقل (Naqil)";
            Width = 1180;
            Height = 760;
            MinimumSize = new Size(420, 560);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(10, 11, 14);
            ForeColor = Color.FromArgb(243, 244, 246);

            try
            {
                Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? SystemIcons.Application;
            }
            catch
            {
                Icon = SystemIcons.Application;
            }

            if (_startMinimized)
            {
                WindowState = FormWindowState.Minimized;
                ShowInTaskbar = false;
                Opacity = 0;
            }

            SetupWebViewControl();
            SetupTrayIcon();

            HandleCreated += (s, e) => ApplyDarkTitleBar();
            Shown += async (s, e) =>
            {
                if (_firstShownHandled) return;
                _firstShownHandled = true;

                if (_startMinimized)
                {
                    Hide();
                    Opacity = 1;
                    ShowInTaskbar = true;
                }

                await InitializeWebViewAsync();
            };

            FormClosing += (s, e) =>
            {
                if (!_allowExit && e.CloseReason == CloseReason.UserClosing)
                {
                    e.Cancel = true;
                    Hide();
                    if (!_shownMinimizeTip)
                    {
                        _shownMinimizeTip = true;
                        _tray.ShowBalloonTip(
                            3000,
                            "ناقل يعمل في الخلفية",
                            "سيبقى ناقل جاهزاً بجانب الساعة لاستقبال ملفاتك من الجوال. للإنهاء اضغط بالزر الأيمن على الأيقونة.",
                            ToolTipIcon.Info
                        );
                    }
                }
            };
        }

        private void ApplyDarkTitleBar()
        {
            try
            {
                int enabled = 1;
                if (DwmSetWindowAttribute(Handle, DWMWA_USE_IMMERSIVE_DARK_MODE, ref enabled, sizeof(int)) != 0)
                {
                    DwmSetWindowAttribute(Handle, DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1, ref enabled, sizeof(int));
                }
            }
            catch
            {
                // Ignore on older Windows versions
            }
        }

        private void SetupWebViewControl()
        {
            _webView = new WebView2
            {
                Dock = DockStyle.Fill,
                DefaultBackgroundColor = Color.FromArgb(10, 11, 14)
            };
            Controls.Add(_webView);
        }

        private async Task InitializeWebViewAsync()
        {
            try
            {
                string userDataFolder = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "Naqil",
                    "UserData"
                );
                Directory.CreateDirectory(userDataFolder);

                var env = await CoreWebView2Environment.CreateAsync(null, userDataFolder);
                await _webView.EnsureCoreWebView2Async(env);

                var core = _webView.CoreWebView2;
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.IsZoomControlEnabled = false;
                core.Settings.AreDefaultContextMenusEnabled = true;

                // Clear stale HTTP/SW cache when upgrading to a newer Naqil.exe while preserving IndexedDB & localStorage
                try
                {
                    string verFile = Path.Combine(
                        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                        "Naqil",
                        "last-version.txt"
                    );
                    string lastVer = File.Exists(verFile) ? File.ReadAllText(verFile).Trim() : "";
                    string curVer = Program.AppVersionCode.ToString();
                    if (lastVer != curVer)
                    {
                        await core.Profile.ClearBrowsingDataAsync(
                            CoreWebView2BrowsingDataKinds.DiskCache | CoreWebView2BrowsingDataKinds.CacheStorage
                        );
                        File.WriteAllText(verFile, curVer);
                    }
                }
                catch
                {
                }

                core.PermissionRequested += (s, e) =>
                {
                    if (e.PermissionKind == CoreWebView2PermissionKind.Microphone ||
                        e.PermissionKind == CoreWebView2PermissionKind.ClipboardRead)
                    {
                        e.State = CoreWebView2PermissionState.Allow;
                    }
                };

                core.NewWindowRequested += (s, e) =>
                {
                    e.Handled = true;
                    OpenExternalInBrowser(e.Uri);
                };

                core.NavigationStarting += (s, e) =>
                {
                    if (string.IsNullOrEmpty(e.Uri)) return;
                    Uri target;
                    if (Uri.TryCreate(e.Uri, UriKind.Absolute, out target))
                    {
                        bool isLocalApp = (target.Host == "localhost" || target.Host == "127.0.0.1") && target.Port == _port;
                        if (!isLocalApp && (target.Scheme == "http" || target.Scheme == "https"))
                        {
                            e.Cancel = true;
                            OpenExternalInBrowser(e.Uri);
                        }
                    }
                };

                core.DownloadStarting += (s, e) =>
                {
                    try
                    {
                        string downloadsDir = Path.Combine(
                            Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                            "Downloads",
                            "Naqil"
                        );
                        Directory.CreateDirectory(downloadsDir);
                        string fileName = Path.GetFileName(e.ResultFilePath);
                        if (!string.IsNullOrEmpty(fileName))
                        {
                            e.ResultFilePath = Path.Combine(downloadsDir, fileName);
                        }
                    }
                    catch
                    {
                    }
                };

                core.Navigate("http://localhost:" + _port + "/");
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "تعذر تشغيل محرك WebView2 داخل نافذة التطبيق.\n" +
                    "تأكد من تثبيت Microsoft Edge WebView2 Runtime على ويندوز.\n\n" +
                    "التفاصيل: " + ex.Message,
                    "ناقل (Naqil)",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Warning
                );
                OpenExternalInBrowser("http://localhost:" + _port + "/");
            }
        }

        private void SetupTrayIcon()
        {
            _tray = new NotifyIcon
            {
                Icon = Icon,
                Text = "ناقل (Naqil) — يعمل على الشبكة المحلية",
                Visible = true
            };

            var menu = new ContextMenuStrip
            {
                RightToLeft = RightToLeft.Yes
            };

            var openItem = new ToolStripMenuItem("فتح تطبيق ناقل");
            openItem.Font = new Font(openItem.Font, FontStyle.Bold);
            openItem.Click += (s, e) => BringToFrontWindow();
            menu.Items.Add(openItem);

            var copyUrlItem = new ToolStripMenuItem("نسخ رابط الجوال على الواي فاي");
            copyUrlItem.Click += (s, e) =>
            {
                var ips = EmbeddedNaqilServer.GetLanAddresses();
                string url = ips.Count > 0 ? ("http://" + ips[0].Address + ":" + _port) : ("http://localhost:" + _port);
                try { Clipboard.SetText(url); } catch { }
                _tray.ShowBalloonTip(2500, "ناقل (Naqil)", "تم نسخ رابط الجوال: " + url, ToolTipIcon.Info);
            };
            menu.Items.Add(copyUrlItem);

            _autoStartItem = new ToolStripMenuItem("تشغيل تلقائي مع الويندوز")
            {
                Checked = IsAutoStartEnabled()
            };
            _autoStartItem.Click += (s, e) => ToggleAutoStart();
            menu.Items.Add(_autoStartItem);

            menu.Items.Add(new ToolStripSeparator());

            var exitItem = new ToolStripMenuItem("إنهاء ناقل تماماً");
            exitItem.Click += (s, e) => ExitCompletely();
            menu.Items.Add(exitItem);

            _tray.ContextMenuStrip = menu;
            _tray.DoubleClick += (s, e) => BringToFrontWindow();
        }

        private void BringToFrontWindow()
        {
            ShowInTaskbar = true;
            if (!Visible) Show();
            if (WindowState == FormWindowState.Minimized)
                WindowState = FormWindowState.Normal;
            Activate();
            TopMost = true;
            TopMost = false;
        }

        private bool IsAutoStartEnabled()
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(AutoStartRegPath, false))
                {
                    if (key == null) return false;
                    object val = key.GetValue(AutoStartValueName);
                    return val != null && !string.IsNullOrWhiteSpace(val.ToString());
                }
            }
            catch
            {
                return false;
            }
        }

        private void ToggleAutoStart()
        {
            bool nextState = !_autoStartItem.Checked;
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(AutoStartRegPath, true))
                {
                    if (key == null) return;
                    if (nextState)
                    {
                        string cmd = "\"" + Application.ExecutablePath + "\" --minimized";
                        key.SetValue(AutoStartValueName, cmd, RegistryValueKind.String);
                    }
                    else
                    {
                        if (key.GetValue(AutoStartValueName) != null)
                            key.DeleteValue(AutoStartValueName, false);
                    }
                }
                _autoStartItem.Checked = nextState;
                _tray.ShowBalloonTip(
                    2500,
                    "ناقل (Naqil)",
                    nextState ? "تم تفعيل التشغيل التلقائي مع بدء الويندوز" : "تم إيقاف التشغيل التلقائي مع الويندوز",
                    ToolTipIcon.Info
                );
            }
            catch
            {
                _tray.ShowBalloonTip(2500, "ناقل (Naqil)", "تعذر تعديل إعداد التشغيل التلقائي", ToolTipIcon.Warning);
            }
        }

        private void ExitCompletely()
        {
            _allowExit = true;
            if (_tray != null)
            {
                _tray.Visible = false;
                _tray.Dispose();
                _tray = null;
            }
            if (_server != null)
            {
                _server.Stop();
            }
            Close();
            Application.Exit();
        }

        protected override void WndProc(ref Message m)
        {
            if (_showWindowMsgId != 0 && m.Msg == _showWindowMsgId)
            {
                BringToFrontWindow();
                return;
            }
            base.WndProc(ref m);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                if (_tray != null)
                {
                    _tray.Visible = false;
                    _tray.Dispose();
                    _tray = null;
                }
            }
            base.Dispose(disposing);
        }

        private static void OpenExternalInBrowser(string url)
        {
            if (string.IsNullOrWhiteSpace(url)) return;
            try
            {
                Process.Start(new ProcessStartInfo { FileName = url, UseShellExecute = true });
            }
            catch
            {
            }
        }
    }
}
