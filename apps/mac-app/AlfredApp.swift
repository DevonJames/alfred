import AppKit
import Foundation
import ServiceManagement
import SwiftUI
import WebKit

@MainActor
final class Supervisor: ObservableObject {
  enum Phase: Equatable {
    case stopped
    case starting
    case running
    case failed(String)
  }

  @Published var phase: Phase = .stopped
  @Published var relay = "Relay unknown"
  @Published var launchAtLogin = SMAppService.mainApp.status == .enabled
  private var processes: [Process] = []
  private var poll: Timer?
  private var didShowWindow = false
  private var appReady = false
  private var stopping = false
  private let talkWindow = AlfredTalkWindow.shared
  static var shared: Supervisor?

  /// The menu bar app is the server. Launch starts it; Open never shows an empty page.
  init() {
    Self.shared = self
    start()
  }

  func start() {
    if processes.contains(where: { $0.isRunning }) { return }
    guard let node = Bundle.main.url(forResource: "node", withExtension: nil)?.appendingPathComponent("bin/node"),
          let main = Bundle.main.url(forResource: "server", withExtension: nil)?
            .appendingPathComponent("desktop/dist/main.js"),
          FileManager.default.fileExists(atPath: node.path),
          FileManager.default.fileExists(atPath: main.path)
    else {
      phase = .failed("The Alfred server files are missing from this app.")
      return
    }

    let support = FileManager.default.homeDirectoryForCurrentUser
      .appendingPathComponent("Library/Application Support/Alfred", isDirectory: true)
    let logs = FileManager.default.homeDirectoryForCurrentUser
      .appendingPathComponent("Library/Logs/Alfred", isDirectory: true)
    try? FileManager.default.createDirectory(at: support, withIntermediateDirectories: true)
    try? FileManager.default.createDirectory(at: logs, withIntermediateDirectories: true)

    let desktopRoot = main.deletingLastPathComponent().deletingLastPathComponent()
    let resources = Bundle.main.resourceURL
    let voiceRoot = resources?.appendingPathComponent("server/voice")
    let brokerFile = Bundle.main.url(forResource: "broker", withExtension: "url")
    let broker = brokerFile.flatMap { try? String(contentsOf: $0, encoding: .utf8) }?
      .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let owner = broker.isEmpty

    var env = baseEnvironment()
    env["HOST"] = owner ? "0.0.0.0" : "127.0.0.1"
    env["PORT"] = "3000"
    env["ALFRED_DATA_ROOT"] = dataRoot(support: support).path
    env["ALFRED_GPT_LIVE_VOICE_CACHE"] = support.appendingPathComponent("gpt-live-voice.json").path
    if let voiceEntry = voiceRoot?.appendingPathComponent("dist/main-live.js") {
      env["ALFRED_VOICE_ENTRY"] = voiceEntry.path
    }
    if let calendar = resources?.appendingPathComponent("helpers/CalendarHelper.app"),
       FileManager.default.fileExists(atPath: calendar.path) {
      env["ALFRED_CALENDAR_HELPER"] = calendar.path
    }
    if let reminders = resources?.appendingPathComponent("helpers/RemindersHelper.app"),
       FileManager.default.fileExists(atPath: reminders.path) {
      env["ALFRED_REMINDERS_HELPER"] = reminders.path
    }
    for (key, value) in secretEnvironment(support: support) {
      env[key] = value
    }
    if owner {
      env["ALFRED_MANAGED_VOICE"] = "0"
    } else {
      env["ALFRED_REQUIRE_SETUP"] = "1"
      env["ALFRED_MANAGED_VOICE"] = "1"
      env["ALFRED_VOICE_STACK"] = env["ALFRED_VOICE_STACK"] ?? "live"
      env["ALFRED_FRIEND_BROKER"] = broker
    }

    phase = .starting
    let desktopLog = logs.appendingPathComponent("desktop.log")
    guard let desktop = launch(node: node, arguments: [main.path], cwd: desktopRoot, env: env, log: desktopLog) else {
      return
    }
    processes = [desktop]
    if owner, let voiceRoot {
      let cascade = voiceRoot.appendingPathComponent("dist/main.js")
      let live = voiceRoot.appendingPathComponent("dist/main-live.js")
      if FileManager.default.fileExists(atPath: cascade.path),
         let proc = launch(node: node, arguments: [cascade.path], cwd: voiceRoot, env: env, log: logs.appendingPathComponent("voice.log")) {
        processes.append(proc)
      }
      if FileManager.default.fileExists(atPath: live.path),
         let proc = launch(node: node, arguments: [live.path, "start"], cwd: voiceRoot, env: env, log: logs.appendingPathComponent("voice-live.log")) {
        processes.append(proc)
      }
    }
    schedulePoll(log: desktopLog)
    showWindow()
  }

  func stop() {
    stopping = true
    poll?.invalidate()
    let running = processes.filter { $0.isRunning }
    processes = []
    if running.isEmpty {
      phase = .stopped
      relay = "Relay unknown"
      return
    }
    for proc in running { proc.terminate() }
    DispatchQueue.main.asyncAfter(deadline: .now() + 4) {
      for proc in running where proc.isRunning {
        kill(proc.processIdentifier, SIGKILL)
      }
    }
  }

  func markReady() {
    appReady = true
    NSApp.setActivationPolicy(.regular)
    showWindow()
  }

  func showWindow(path: String = "/") {
    guard appReady else { return }
    talkWindow.show(path: path.isEmpty ? "/" : path)
  }

  func toggleLogin() {
    do {
      if launchAtLogin {
        try SMAppService.mainApp.unregister()
        launchAtLogin = false
      } else {
        try SMAppService.mainApp.register()
        launchAtLogin = SMAppService.mainApp.status == .enabled
      }
    } catch {
      phase = .failed(error.localizedDescription)
    }
  }

  func quit() {
    stop()
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
      NSApp.terminate(nil)
    }
  }

  private func launch(node: URL, arguments: [String], cwd: URL, env: [String: String], log: URL) -> Process? {
    if !FileManager.default.fileExists(atPath: log.path) {
      FileManager.default.createFile(atPath: log.path, contents: nil)
    }
    guard let handle = try? FileHandle(forWritingTo: log) else {
      phase = .failed("Could not open the Alfred log.")
      return nil
    }
    handle.seekToEndOfFile()
    let proc = Process()
    proc.executableURL = node
    proc.arguments = arguments
    proc.currentDirectoryURL = cwd
    proc.environment = env
    proc.standardOutput = handle
    proc.standardError = handle
    do {
      try proc.run()
    } catch {
      phase = .failed(error.localizedDescription)
      return nil
    }
    proc.terminationHandler = { [weak self] exited in
      Task { @MainActor in
        guard let self else { return }
        guard exited.executableURL?.lastPathComponent == "node" else { return }
        let args = exited.arguments ?? []
        let isDesktop = args.contains { $0.hasSuffix("desktop/dist/main.js") || $0.hasSuffix("/main.js") && $0.contains("/desktop/") }
        if !isDesktop { return }
        let siblings = self.processes.filter { $0.processIdentifier != exited.processIdentifier && $0.isRunning }
        self.processes.removeAll()
        self.poll?.invalidate()
        for sibling in siblings { sibling.terminate() }
        if self.stopping {
          self.stopping = false
          self.phase = .stopped
        } else {
          let reason = Self.tail(log) ?? "Alfred stopped."
          self.phase = exited.terminationStatus == 0 ? .stopped : .failed(reason)
        }
        self.relay = "Relay unknown"
      }
    }
    return proc
  }

  private func schedulePoll(log: URL) {
    poll?.invalidate()
    poll = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in
      Task { @MainActor in self?.refresh(log: log) }
    }
  }

  private func refresh(log: URL) {
    guard processes.contains(where: { $0.isRunning }) else { return }
    let task = URLSession.shared.dataTask(with: URL(string: "http://127.0.0.1:3000/connect/health")!) { [weak self] _, response, _ in
      let ok = (response as? HTTPURLResponse)?.statusCode == 200
      Task { @MainActor in
        guard let self, self.processes.contains(where: { $0.isRunning }) else { return }
        if ok {
          self.phase = .running
          if !self.didShowWindow {
            self.didShowWindow = true
            self.showWindow()
          }
          self.refreshRelay()
        } else if case .starting = self.phase {
          self.phase = .starting
        }
      }
    }
    task.resume()
  }

  private func refreshRelay() {
    guard let url = URL(string: "http://127.0.0.1:3000/connect/info") else { return }
    let task = URLSession.shared.dataTask(with: url) { [weak self] data, _, _ in
      let connected = (try? JSONSerialization.jsonObject(with: data ?? Data()) as? [String: Any])?["relayConnected"] as? Bool
      Task { @MainActor in
        guard let self else { return }
        if connected == true { self.relay = "Relay connected" }
        else if connected == false { self.relay = "Relay offline" }
      }
    }
    task.resume()
  }

  private func baseEnvironment() -> [String: String] {
    var env: [String: String] = [:]
    for key in ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE"] {
      if let value = ProcessInfo.processInfo.environment[key] { env[key] = value }
    }
    return env
  }

  private func dataRoot(support: URL) -> URL {
    let pointer = support.appendingPathComponent("data-root")
    if let text = try? String(contentsOf: pointer, encoding: .utf8) {
      let path = text.trimmingCharacters(in: .whitespacesAndNewlines)
      let identity = URL(fileURLWithPath: path).appendingPathComponent("desktop-client/identity.json")
      if !path.isEmpty, FileManager.default.fileExists(atPath: identity.path) {
        return URL(fileURLWithPath: path, isDirectory: true)
      }
    }
    return support
  }

  /// Secrets live in Application Support/Alfred/env (mode 600). Reading the
  /// Keychain here prompts once per key and blocks the server from starting.
  private func secretEnvironment(support: URL) -> [String: String] {
    parseEnv(support.appendingPathComponent("env"))
  }

  private func parseEnv(_ url: URL) -> [String: String] {
    guard let text = try? String(contentsOf: url, encoding: .utf8) else { return [:] }
    var values: [String: String] = [:]
    for line in text.split(whereSeparator: \.isNewline) {
      let raw = String(line).trimmingCharacters(in: .whitespaces)
      if raw.isEmpty || raw.hasPrefix("#") { continue }
      guard let eq = raw.firstIndex(of: "=") else { continue }
      let key = String(raw[..<eq]).trimmingCharacters(in: .whitespaces)
      var value = String(raw[raw.index(after: eq)...]).trimmingCharacters(in: .whitespaces)
      if value.count >= 2, value.hasPrefix("\""), value.hasSuffix("\"") {
        value = String(value.dropFirst().dropLast())
      }
      if key == "HOST" || key == "PORT" || key == "ALFRED_DATA_ROOT" { continue }
      if !key.isEmpty { values[key] = value }
    }
    return values
  }

  private static func tail(_ url: URL) -> String? {
    guard let text = try? String(contentsOf: url, encoding: .utf8) else { return nil }
    return text.split(whereSeparator: \.isNewline).suffix(2).map(String.init).joined(separator: " ")
  }
}

final class AlfredTalkWindow: NSObject, WKNavigationDelegate, WKUIDelegate, NSWindowDelegate {
  static let shared = AlfredTalkWindow()
  private var window: NSWindow?
  private var webView: WKWebView?
  private var shownPath: String?

  func show(path: String) {
    NSApp.setActivationPolicy(.regular)
    NSApp.activate(ignoringOtherApps: true)
    let view = ensure()
    window?.makeKeyAndOrderFront(nil)
    load(path, into: view)
  }

  private func ensure() -> WKWebView {
    if let webView { return webView }
    let window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1100, height: 760),
      styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered,
      defer: false
    )
    window.title = "Alfred"
    window.isReleasedWhenClosed = false
    window.delegate = self
    window.minSize = NSSize(width: 720, height: 520)
    window.center()
    let config = WKWebViewConfiguration()
    config.mediaTypesRequiringUserActionForPlayback = []
    let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 1100, height: 760), configuration: config)
    view.autoresizingMask = [.width, .height]
    view.navigationDelegate = self
    view.uiDelegate = self
    // Keep the web view inside the window's existing content view. Replacing
    // that view is what left the window blank.
    window.contentView?.addSubview(view)
    window.makeKeyAndOrderFront(nil)
    self.window = window
    self.webView = view
    return view
  }

  /// Load only after the server answers. Loading earlier leaves a blank page.
  private func load(_ path: String, into view: WKWebView) {
    if shownPath == path { return }
    let address = "http://127.0.0.1:3000\(path)"
    let probe = URL(string: "http://127.0.0.1:3000/")!
    URLSession.shared.dataTask(with: probe) { _, response, _ in
      let ok = (response as? HTTPURLResponse)?.statusCode == 200
      DispatchQueue.main.async { [weak self, weak view] in
        guard let self, let view else { return }
        if ok {
          self.shownPath = path
          if let url = URL(string: address) {
            view.load(URLRequest(url: url))
          }
        } else {
          DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
            self.load(path, into: view)
          }
        }
      }
    }.resume()
  }

  func windowShouldClose(_ sender: NSWindow) -> Bool {
    sender.orderOut(nil)
    NSApp.setActivationPolicy(.accessory)
    return false
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    let code = (error as NSError).code
    if code == NSURLErrorCancelled { return }
    let path = shownPath ?? "/"
    shownPath = nil
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in
      self?.show(path: path)
    }
  }

  func webView(
    _ webView: WKWebView,
    requestMediaCapturePermissionFor origin: WKSecurityOrigin,
    initiatedByFrame frame: WKFrameInfo,
    type: WKMediaCaptureType,
    decisionHandler: @escaping (WKPermissionDecision) -> Void
  ) {
    decisionHandler(.grant)
  }
}

extension Notification.Name {
  static let alfredOpenWindow = Notification.Name("alfredOpenWindow")
}

final class AppDelegate: NSObject, NSApplicationDelegate {
  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.setActivationPolicy(.regular)
    Supervisor.shared?.markReady()
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
    false
  }
}

@main
struct AlfredApp: App {
  @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
  @StateObject private var supervisor = Supervisor()

  var body: some Scene {
    MenuBarExtra {
      VStack(alignment: .leading, spacing: 8) {
        Text(status).font(.headline)
        Text(supervisor.relay).font(.caption).foregroundStyle(.secondary)
        Button(supervisor.phase == .running || supervisor.phase == .starting ? "Stop Alfred" : "Start Alfred") {
          if supervisor.phase == .running || supervisor.phase == .starting { supervisor.stop() }
          else { supervisor.start() }
        }
        Button("Open Alfred") { supervisor.showWindow() }
        Button("Claim code") { supervisor.showWindow(path: "/#claim") }
        Toggle("Launch at login", isOn: Binding(
          get: { supervisor.launchAtLogin },
          set: { _ in supervisor.toggleLogin() }
        ))
        Divider()
        Button("Quit") { supervisor.quit() }
      }
      .padding(12)
      .frame(width: 260)
    } label: {
      Image(systemName: supervisor.phase == .running ? "waveform" : "waveform.badge.minus")
    }
    .menuBarExtraStyle(.window)
  }

  private var status: String {
    switch supervisor.phase {
    case .stopped: "Stopped"
    case .starting: "Starting"
    case .running: "Running"
    case .failed(let reason): reason
    }
  }
}
