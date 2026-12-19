import Foundation
import Network

final class LocalLoopbackServer {
    private let port: UInt16
    private let wwwRoot: URL
    private let queue = DispatchQueue(label: "com.adil499.naqil.loopback", qos: .userInitiated)
    private var listener: NWListener?

    init(port: UInt16) {
        self.port = port
        if let resUrl = Bundle.main.resourceURL {
            self.wwwRoot = resUrl.appendingPathComponent("www", isDirectory: true)
        } else {
            self.wwwRoot = Bundle.main.bundleURL.appendingPathComponent("www", isDirectory: true)
        }
    }

    func start(onReady: @escaping () -> Void) {
        if listener != nil {
            onReady()
            return
        }

        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        if let nwPort = NWEndpoint.Port(rawValue: port) {
            params.requiredLocalEndpoint = NWEndpoint.hostPort(host: .ipv4(.loopback), port: nwPort)
        }

        do {
            let newListener = try NWListener(using: params)
            var didNotify = false

            newListener.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    if !didNotify {
                        didNotify = true
                        DispatchQueue.main.async { onReady() }
                    }
                case .failed:
                    if !didNotify {
                        didNotify = true
                        DispatchQueue.main.async { onReady() }
                    }
                default:
                    break
                }
            }

            newListener.newConnectionHandler = { [weak self] connection in
                self?.handleConnection(connection)
            }

            self.listener = newListener
            newListener.start(queue: queue)
        } catch {
            DispatchQueue.main.async { onReady() }
        }
    }

    func stop() {
        listener?.cancel()
        listener = nil
    }

    private func handleConnection(_ connection: NWConnection) {
        connection.start(queue: queue)
        receiveRequest(on: connection, buffer: Data())
    }

    private func receiveRequest(on connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 16384) { [weak self] data, _, isComplete, error in
            guard let self = self else {
                connection.cancel()
                return
            }

            var accumulated = buffer
            if let chunk = data {
                accumulated.append(chunk)
            }

            if let headerRange = accumulated.range(of: Data("\r\n\r\n".utf8)) {
                let headerData = accumulated.subdata(in: 0..<headerRange.lowerBound)
                self.respond(to: headerData, on: connection)
                return
            }

            if isComplete || error != nil || accumulated.count > 32768 {
                connection.cancel()
                return
            }

            self.receiveRequest(on: connection, buffer: accumulated)
        }
    }

    private func respond(to headerData: Data, on connection: NWConnection) {
        guard let headerText = String(data: headerData, encoding: .utf8),
              let firstLine = headerText.components(separatedBy: "\r\n").first else {
            send(status: "400 Bad Request", mime: "text/plain", body: Data("Bad Request".utf8), on: connection)
            return
        }

        let parts = firstLine.split(separator: " ")
        var rawPath = parts.count >= 2 ? String(parts[1]) : "/"
        if let qIdx = rawPath.firstIndex(of: "?") {
            rawPath = String(rawPath[..<qIdx])
        }
        if rawPath.isEmpty || rawPath == "/" {
            rawPath = "/index.html"
        }

        let cleanPath = rawPath.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if cleanPath.contains("..") {
            send(status: "403 Forbidden", mime: "text/plain", body: Data("Forbidden".utf8), on: connection)
            return
        }

        let fileUrl = wwwRoot.appendingPathComponent(cleanPath)
        guard FileManager.default.fileExists(atPath: fileUrl.path),
              let fileData = try? Data(contentsOf: fileUrl) else {
            send(status: "404 Not Found", mime: "text/plain", body: Data("Not Found".utf8), on: connection)
            return
        }

        send(status: "200 OK", mime: guessMime(cleanPath), body: fileData, on: connection)
    }

    private func send(status: String, mime: String, body: Data, on connection: NWConnection) {
        let header = "HTTP/1.1 \(status)\r\n"
            + "Content-Type: \(mime)\r\n"
            + "Content-Length: \(body.count)\r\n"
            + "Cache-Control: no-cache\r\n"
            + "Access-Control-Allow-Origin: *\r\n"
            + "Connection: close\r\n\r\n"

        var response = Data(header.utf8)
        response.append(body)

        connection.send(content: response, completion: .contentProcessed { _ in
            connection.cancel()
        })
    }

    private func guessMime(_ path: String) -> String {
        let lower = path.lowercased()
        if lower.hasSuffix(".html") { return "text/html; charset=utf-8" }
        if lower.hasSuffix(".css") { return "text/css; charset=utf-8" }
        if lower.hasSuffix(".js") { return "application/javascript; charset=utf-8" }
        if lower.hasSuffix(".json") { return "application/json; charset=utf-8" }
        if lower.hasSuffix(".png") { return "image/png" }
        if lower.hasSuffix(".svg") { return "image/svg+xml" }
        if lower.hasSuffix(".ico") { return "image/x-icon" }
        if lower.hasSuffix(".jpg") || lower.hasSuffix(".jpeg") { return "image/jpeg" }
        return "application/octet-stream"
    }
}
