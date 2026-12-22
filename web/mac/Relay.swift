// Relay for the Mac: the pill in its own small window, above every app. The window shows Relay's own page with the
// Safari engine that is part of macOS, so there is no browser inside. All it adds is what a page cannot do: float,
// stay on every desktop, sit in the menu bar, listen to a shortcut and open threads in T3 Code.
import AppKit
import Carbon.HIToolbox
import MediaPlayer
import ServiceManagement
import UserNotifications
import WebKit

let address = URL(string: Bundle.main.object(forInfoDictionaryKey: "RelayAddress") as? String ?? "") ?? URL(string: "http://localhost:4820")!

/** Takes clicks and keys without bringing Relay in front of the app the user works in. */
final class Pill: NSPanel {
  override var canBecomeKey: Bool { true }
}

final class Page: WKWebView {
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

final class RelayApp: NSObject, NSApplicationDelegate, NSMenuDelegate, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler, UNUserNotificationCenterDelegate {
  private let size = NSSize(width: 184, height: 44)
  private var pill: Pill!
  private var page: Page!
  private var icon: NSStatusItem!
  private var loginItem: NSMenuItem!
  private var hotKey: EventHotKeyRef?
  private var inCall = false
  private var grip: (mouse: NSPoint, corner: NSPoint)?
  /** Where the top of the pill belongs. Near the bottom of the screen an open panel pushes it up for a while. */
  private var top: CGFloat = 0
  /** The user can make everything bigger or smaller. The page counts in its own size. */
  private var zoom: CGFloat = 1

  func applicationDidFinishLaunching(_ notification: Notification) {
    makePill()
    makeMenu()
    makeEditMenu()
    UNUserNotificationCenter.current().delegate = self
    listenForShortcut()
    takePlayButtons()
    page.load(URLRequest(url: address))
    show()
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    show()
    return false
  }

  // ------------------------------------------------------------------------------------------ window

  private func makePill() {
    let settings = WKWebViewConfiguration()
    settings.mediaTypesRequiringUserActionForPlayback = []
    settings.preferences.inactiveSchedulingPolicy = .none // A hidden pill still notices threads that wait.
    settings.userContentController.add(self, name: "relay")
    page = Page(frame: NSRect(origin: .zero, size: size), configuration: settings)
    page.uiDelegate = self
    page.navigationDelegate = self
    page.autoresizingMask = [.width, .height]
    page.setValue(false, forKey: "drawsBackground")

    pill = Pill(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    pill.contentView = page
    pill.level = .floating
    pill.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    pill.isOpaque = false
    pill.backgroundColor = .clear
    pill.hasShadow = true
    pill.hidesOnDeactivate = false
    pill.isReleasedWhenClosed = false
    pill.setFrameOrigin(savedCorner())
    top = pill.frame.maxY
    NotificationCenter.default.addObserver(self, selector: #selector(screensChanged), name: NSApplication.didChangeScreenParametersNotification, object: nil)

    // The page says when a drag starts. From there the window follows the mouse until the button is released.
    _ = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDragged, .leftMouseUp]) { [weak self] event in
      guard let self, let grip = self.grip else { return event }
      if event.type == .leftMouseUp {
        self.grip = nil
        if self.pill.frame.origin != grip.corner { // A click alone moves nothing.
          self.top = self.pill.frame.maxY
          self.saveCorner()
        }
        return event
      }
      let mouse = NSEvent.mouseLocation
      self.pill.setFrameOrigin(NSPoint(x: grip.corner.x + mouse.x - grip.mouse.x, y: grip.corner.y + mouse.y - grip.mouse.y))
      return nil
    }
  }

  @objc private func show() {
    pill.orderFrontRegardless()
  }

  @objc private func showOrHide() {
    if pill.isVisible, !inCall { pill.orderOut(nil) } else { show() }
  }

  /** On the right half of the screen the pill keeps its right edge when it gets wider, so it never grows off the screen. */
  private func onTheRight(_ frame: NSRect) -> Bool {
    frame.midX > (pill.screen ?? NSScreen.main)?.visibleFrame.midX ?? 0
  }

  /** The top left corner of the closed pill, because it grows downwards. */
  private func saveCorner() {
    let left = onTheRight(pill.frame) ? pill.frame.maxX - (size.width * zoom).rounded() : pill.frame.minX
    UserDefaults.standard.set([Double(left), Double(pill.frame.maxY)], forKey: "corner")
  }

  /** Where the user left it, unless that screen is gone. */
  private func savedCorner() -> NSPoint {
    if let saved = UserDefaults.standard.array(forKey: "corner") as? [Double], saved.count == 2 {
      let spot = NSPoint(x: CGFloat(saved[0]), y: CGFloat(saved[1]) - size.height)
      let frame = NSRect(origin: spot, size: size)
      if NSScreen.screens.contains(where: { $0.visibleFrame.contains(frame) }) { return spot }
    }
    let room = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1280, height: 800)
    return NSPoint(x: room.maxX - size.width - 24, y: room.maxY - size.height - 24)
  }

  /** A screen came or went. The pill must never stay where nobody can see it. */
  @objc private func screensChanged() {
    let corner = savedCorner()
    let open = NSSize(width: pill.frame.width / zoom, height: pill.frame.height / zoom)
    top = corner.y + size.height
    pill.setFrame(NSRect(origin: corner, size: size), display: false)
    grow(to: open)
  }

  private func grow(to wanted: NSSize) {
    let old = pill.frame
    let wide = min(max(wanted.width, size.width) * zoom, 560).rounded(), tall = min(max(wanted.height, size.height) * zoom, 760).rounded()
    var frame = NSRect(x: onTheRight(old) ? old.maxX - wide : old.minX, y: top - tall, width: wide, height: tall)
    if let room = pill.screen?.visibleFrame, frame.minY < room.minY { frame.origin.y = room.minY }
    pill.setFrame(frame, display: true)
    pill.invalidateShadow()
  }

  // ------------------------------------------------------------------------------- menu bar, shortcut

  private func makeMenu() {
    icon = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    icon.button?.imagePosition = .imageLeading
    icon.button?.image = NSImage(systemSymbolName: "phone.bubble", accessibilityDescription: "Relay") ?? NSImage(systemSymbolName: "phone", accessibilityDescription: "Relay")
    let menu = NSMenu()
    menu.delegate = self
    let call = NSMenuItem(title: "Talk or hang up", action: #selector(callOrHangUp), keyEquivalent: "r")
    call.keyEquivalentModifierMask = [.control, .option]
    loginItem = NSMenuItem(title: "Open at login", action: #selector(switchLogin), keyEquivalent: "")
    let items = [
      NSMenuItem(title: "Show or hide Relay", action: #selector(showOrHide), keyEquivalent: ""), call, .separator(), loginItem!,
      NSMenuItem(title: "Reload", action: #selector(reload), keyEquivalent: "")
    ]
    for item in items {
      if !item.isSeparatorItem { item.target = self }
      menu.addItem(item)
    }
    menu.addItem(.separator())
    menu.addItem(NSMenuItem(title: "Quit Relay", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))
    icon.menu = menu
  }

  /** Never on the screen, but without it Command-C and Command-V do nothing in the text box. */
  private func makeEditMenu() {
    let edit = NSMenu(title: "Edit"), item = NSMenuItem(), main = NSMenu()
    edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
    edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    item.submenu = edit
    main.addItem(item)
    NSApplication.shared.mainMenu = main
  }

  // --------------------------------------------------------------------------------- notifications

  /** macOS asks the user once, the first time there is something to say. */
  private func notify(_ id: String, _ title: String, _ text: String) {
    let center = UNUserNotificationCenter.current(), content = UNMutableNotificationContent()
    content.title = title
    content.body = text
    center.requestAuthorization(options: [.alert, .sound]) { allowed, _ in
      if allowed { center.add(UNNotificationRequest(identifier: id, content: content, trigger: nil)) }
    }
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
    done([.banner, .list])
  }

  /** A click shows the card it was about. */
  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
    let id = response.notification.request.identifier
    DispatchQueue.main.async { [weak self] in
      self?.show()
      self?.page.callAsyncJavaScript("window.relayShow?.(id)", arguments: ["id": id], in: nil, in: .page)
      done()
    }
  }

  func menuWillOpen(_ menu: NSMenu) {
    loginItem.state = SMAppService.mainApp.status == .enabled ? .on : .off
  }

  @objc private func switchLogin() {
    let service = SMAppService.mainApp
    do {
      if service.status == .enabled { try service.unregister() } else { try service.register() }
    } catch {
      NSAlert(error: error).runModal()
    }
  }

  @objc private func reload() {
    page.load(URLRequest(url: address))
    show()
  }

  @objc func callOrHangUp() {
    show()
    page.evaluateJavaScript("document.getElementById('call')?.click()", completionHandler: nil)
  }

  /** Control-Option-R from any app. This way needs no permission to watch the keyboard. */
  private func listenForShortcut() {
    var pressed = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    InstallEventHandler(GetApplicationEventTarget(), { _, _, _ in
      DispatchQueue.main.async { (NSApplication.shared.delegate as? RelayApp)?.callOrHangUp() }
      return noErr
    }, 1, &pressed, nil, nil)
    RegisterEventHotKey(UInt32(kVK_ANSI_R), UInt32(controlKey | optionKey), EventHotKeyID(signature: 0x524C_4159, id: 1), GetApplicationEventTarget(), 0, &hotKey)
  }

  // -------------------------------------------------------------------------------------------- page

  private func isRelay(_ origin: WKSecurityOrigin) -> Bool {
    origin.host == address.host && origin.protocol == address.scheme
  }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.frameInfo.isMainFrame, isRelay(message.frameInfo.securityOrigin), let said = message.body as? [String: Any] else { return }
    if let wanted = said["zoom"] as? Double, wanted >= 0.8, wanted <= 1.5, CGFloat(wanted) != zoom {
      zoom = CGFloat(wanted)
      page.pageZoom = zoom
    }
    if let width = said["width"] as? Double, let height = said["height"] as? Double { grow(to: NSSize(width: width, height: height)) }
    if said["drag"] != nil { grip = (NSEvent.mouseLocation, pill.frame.origin) }
    if said["hide"] != nil { pill.orderOut(nil) }
    if said["browser"] != nil { NSWorkspace.shared.open(address) }
    // How many threads wait for the user, so a hidden pill still tells.
    if let waiting = said["waiting"] as? Int { icon.button?.title = waiting > 0 ? " \(waiting)" : "" }
    if let call = said["call"] as? Bool { holdPlayButtons(call) }
    if let text = said["copy"] as? String {
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(text, forType: .string)
    }
    if let news = said["notify"] as? [String: String], let id = news["id"], let title = news["title"] { notify(id, title, news["text"] ?? "") }
    // A web page that a bot named, in the user's own browser. Never a file or another app.
    if let link = (said["link"] as? String).flatMap({ URL(string: $0) }), ["https", "http"].contains(link.scheme) { NSWorkspace.shared.open(link) }
    // Only a thread in T3 Code.
    if let thread = (said["open"] as? String).flatMap({ URL(string: $0) }), thread.scheme == "t3code", thread.host == "threads", thread.query == nil {
      NSWorkspace.shared.open(thread)
    }
  }

  // ------------------------------------------------------------------------------------ play buttons

  /** Headphones can send "play" when a call starts or ends, and macOS opens Music when no app takes it. */
  private func takePlayButtons() {
    let buttons = MPRemoteCommandCenter.shared()
    for button in [buttons.playCommand, buttons.pauseCommand, buttons.togglePlayPauseCommand] {
      button.isEnabled = false
      button.addTarget { _ in .success }
    }
  }

  /** Relay takes them only during a call and a moment after, so they control the user's music the rest of the time. */
  private func holdPlayButtons(_ call: Bool) {
    inCall = call
    if call { return setPlaying(true) }
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
      if let self, !self.inCall { self.setPlaying(false) }
    }
  }

  private func setPlaying(_ on: Bool) {
    let buttons = MPRemoteCommandCenter.shared(), playing = MPNowPlayingInfoCenter.default()
    for button in [buttons.playCommand, buttons.pauseCommand, buttons.togglePlayPauseCommand] { button.isEnabled = on }
    playing.nowPlayingInfo = on ? [MPMediaItemPropertyTitle: "Relay call"] : nil
    playing.playbackState = on ? .playing : .stopped
  }

  /** macOS itself still asks the user once. Only Relay's own page gets this far. */
  @objc(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:)
  func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void) {
    decisionHandler(isRelay(origin) && type == .microphone ? .grant : .deny)
  }

  @objc(webView:runJavaScriptConfirmPanelWithMessage:initiatedByFrame:completionHandler:)
  func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (Bool) -> Void) {
    let alert = NSAlert()
    alert.messageText = message
    alert.addButton(withTitle: "OK")
    alert.addButton(withTitle: "Cancel")
    NSApplication.shared.activate(ignoringOtherApps: true)
    completionHandler(alert.runModal() == .alertFirstButtonReturn)
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    grow(to: NSSize(width: 280, height: size.height))
    webView.loadHTMLString("""
      <meta name="color-scheme" content="light dark"><style>html{background:transparent}body{margin:0;height:44px;box-sizing:border-box;display:grid;place-items:center;
      font:13px -apple-system;border-radius:22px;background:light-dark(#fff,#1c1b20);color:light-dark(#1f1b2d,#f3f1f7)}</style><body>\(address.host == "localhost" ? "Waiting for Relay…" : "Cannot reach Relay. Is Tailscale on?")
      """, baseURL: nil)
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in self?.page.load(URLRequest(url: address)) }
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    webView.load(URLRequest(url: address))
  }
}

MainActor.assumeIsolated {
  let relay = RelayApp() // The application does not hold on to its delegate, so this must.
  let app = NSApplication.shared
  app.setActivationPolicy(.accessory)
  app.delegate = relay
  withExtendedLifetime(relay) { app.run() }
}
