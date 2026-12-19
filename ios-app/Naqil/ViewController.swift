import UIKit
import WebKit
import Darwin

final class ViewController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    private let localPort: UInt16 = 18923
    private let discoveryPort: Int = 3000
    private var server: LocalLoopbackServer?
    private var webView: WKWebView!

    override var preferredStatusBarStyle: UIStatusBarStyle {
        return .lightContent
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 10.0 / 255.0, green: 11.0 / 255.0, blue: 14.0 / 255.0, alpha: 1.0)

        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []

        let userContent = WKUserContentController()
        userContent.add(self, name: "naqilIOS")

        let safeDeviceName = escapeJsString(UIDevice.current.name)
        let bridgeScript = """
        window.AndroidBridge = {
          platform: 'ios',
          getDeviceName: function() { return '\(safeDeviceName)'; },
          scanLanForServer: function() {
            window.webkit.messageHandlers.naqilIOS.postMessage({ action: 'scanLan' });
          },
          saveBase64File: function(filename, mimeType, base64) {
            window.webkit.messageHandlers.naqilIOS.postMessage({
              action: 'saveFile',
              filename: filename || 'naqil-file',
              mimeType: mimeType || 'application/octet-stream',
              base64: base64 || ''
            });
          },
          openExternalUrl: function(url) {
            window.webkit.messageHandlers.naqilIOS.postMessage({ action: 'openUrl', url: url || '' });
          },
          getPendingShareJson: function() { return '{"text":"","files":[]}'; },
          clearPendingShare: function() {}
        };
        """
        userContent.addUserScript(WKUserScript(source: bridgeScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.userContentController = userContent

        webView = WKWebView(frame: .zero, configuration: config)
        webView.translatesAutoresizingMaskIntoConstraints = false
        webView.isOpaque = false
        webView.backgroundColor = view.backgroundColor
        webView.scrollView.backgroundColor = view.backgroundColor
        webView.scrollView.bounces = false
        webView.navigationDelegate = self
        webView.uiDelegate = self
        view.addSubview(webView)

        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor)
        ])

        let loopback = LocalLoopbackServer(port: localPort)
        self.server = loopback
        loopback.start { [weak self] in
            guard let self = self,
                  let url = URL(string: "http://localhost:\(self.localPort)/index.html") else { return }
            self.webView.load(URLRequest(url: url))
        }
    }

    // MARK: - WKUIDelegate (Microphone permission for Voice Notes on iOS 15+)
    @available(iOS 15.0, *)
    func webView(
        _ webView: WKWebView,
        requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType,
        decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
        decisionHandler(.grant)
    }

    // MARK: - WKNavigationDelegate
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        if let url = navigationAction.request.url {
            if url.host == "localhost" && url.port == Int(localPort) {
                decisionHandler(.allow)
                return
            }
            if url.scheme == "http" || url.scheme == "https" {
                UIApplication.shared.open(url, options: [:], completionHandler: nil)
                decisionHandler(.cancel)
                return
            }
        }
        decisionHandler(.allow)
    }

    // MARK: - WKScriptMessageHandler
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let action = body["action"] as? String else { return }

        switch action {
        case "scanLan":
            scanLanForServer()
        case "openUrl":
            if let raw = body["url"] as? String, let url = URL(string: raw),
               (url.scheme == "http" || url.scheme == "https") {
                UIApplication.shared.open(url, options: [:], completionHandler: nil)
            }
        case "saveFile":
            let filename = (body["filename"] as? String) ?? "naqil-file"
            let base64 = (body["base64"] as? String) ?? ""
            saveAndShareFile(filename: filename, base64: base64)
        default:
            break
        }
    }

    private func saveAndShareFile(filename: String, base64: String) {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let data = Data(base64Encoded: base64, options: .ignoreUnknownCharacters) else { return }
            let sanitized = filename.replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: ":", with: "_")
            let tempUrl = FileManager.default.temporaryDirectory.appendingPathComponent(sanitized)
            do {
                try data.write(to: tempUrl, options: .atomic)
                DispatchQueue.main.async {
                    guard let self = self else { return }
                    let activity = UIActivityViewController(activityItems: [tempUrl], applicationActivities: nil)
                    if let popover = activity.popoverPresentationController {
                        popover.sourceView = self.view
                        popover.sourceRect = CGRect(x: self.view.bounds.midX, y: self.view.bounds.midY, width: 1, height: 1)
                    }
                    self.present(activity, animated: true, completion: nil)
                }
            } catch {
                // Ignore write error
            }
        }
    }

    private func scanLanForServer() {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            let prefixes = self.getLocalSubnets()
            var foundUrl = ""
            let lock = NSLock()
            let group = DispatchGroup()
            let limit = DispatchSemaphore(value: 32)

            let sessionConfig = URLSessionConfiguration.ephemeral
            sessionConfig.timeoutIntervalForRequest = 0.45
            sessionConfig.timeoutIntervalForResource = 0.65
            let session = URLSession(configuration: sessionConfig)

            for prefix in prefixes {
                for host in 1...254 {
                    lock.lock()
                    let alreadyFound = !foundUrl.isEmpty
                    lock.unlock()
                    if alreadyFound { break }

                    limit.wait()
                    group.enter()
                    let ip = "\(prefix)\(host)"
                    guard let url = URL(string: "http://\(ip):\(self.discoveryPort)/health") else {
                        limit.signal()
                        group.leave()
                        continue
                    }

                    let task = session.dataTask(with: url) { data, response, _ in
                        defer {
                            limit.signal()
                            group.leave()
                        }
                        if let http = response as? HTTPURLResponse, http.statusCode == 200,
                           let data = data, let text = String(data: data, encoding: .utf8),
                           (text.contains("Naqil") || text.contains("LocalDrop")) {
                            lock.lock()
                            if foundUrl.isEmpty {
                                foundUrl = "http://\(ip):\(self.discoveryPort)"
                            }
                            lock.unlock()
                        }
                    }
                    task.resume()
                }
            }

            _ = group.wait(timeout: .now() + 4.5)
            session.invalidateAndCancel()

            let safeResult = self.escapeJsString(foundUrl)
            DispatchQueue.main.async {
                self.webView.evaluateJavaScript("window.onLanServerFound && window.onLanServerFound('\(safeResult)')", completionHandler: nil)
            }
        }
    }

    private func getLocalSubnets() -> [String] {
        var prefixes: [String] = []
        var ifaddr: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&ifaddr) == 0, let firstAddr = ifaddr else { return prefixes }
        defer { freeifaddrs(ifaddr) }

        var ptr: UnsafeMutablePointer<ifaddrs>? = firstAddr
        while let current = ptr {
            let flags = Int32(current.pointee.ifa_flags)
            let isUp = (flags & IFF_UP) != 0
            let isLoopback = (flags & IFF_LOOPBACK) != 0
            if isUp && !isLoopback, let addr = current.pointee.ifa_addr, addr.pointee.sa_family == UInt8(AF_INET) {
                var hostBuffer = [CChar](repeating: 0, count: Int(NI_MAXHOST))
                if getnameinfo(addr, socklen_t(addr.pointee.sa_len), &hostBuffer, socklen_t(hostBuffer.count), nil, 0, NI_NUMERICHOST) == 0 {
                    let ip = String(cString: hostBuffer)
                    if ip.hasPrefix("192.168.") || ip.hasPrefix("10.") || ip.hasPrefix("172.") {
                        if let lastDot = ip.lastIndex(of: ".") {
                            let prefix = String(ip[...lastDot])
                            if !prefixes.contains(prefix) {
                                prefixes.append(prefix)
                            }
                        }
                    }
                }
            }
            ptr = current.pointee.ifa_next
        }
        return prefixes
    }

    private func escapeJsString(_ input: String) -> String {
        return input
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "'", with: "\\'")
            .replacingOccurrences(of: "\n", with: " ")
            .replacingOccurrences(of: "\r", with: " ")
    }
}
