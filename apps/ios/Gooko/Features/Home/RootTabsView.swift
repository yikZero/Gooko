import SwiftUI

extension EnvironmentValues {
    /// Opens the new-task sheet the root owns (`RootTabsView`), so a deep link closes it and a task started in another
    /// project opens under that project's page.
    @Entry var openNewTask: (NewTaskSeed) -> Void = { _ in }
}

/// The app's two places: Home (assistants, then projects, two levels: the map) and the inbox (what waits for the person).
/// Search is a page of Home.
enum AppTab: String, Hashable, CaseIterable {
    case home, inbox
}

struct RootTabsView: View {
    @Bindable var appState: AppState
    /// Not restored across launches: a cold launch always opens Home, on the assistant last talked with.
    @State private var tab: AppTab = .home
    @State private var homePath: [HomeRoute]
    /// What the launch opened by itself.
    @State private var launchPath: [HomeRoute]
    /// Nothing opened, switched or sent to the background since launch. A launch that found no assistant yet (first
    /// pairing, a purged cache) opens one once the list arrives; a notification tapped at launch replaces what is on
    /// screen in place.
    @State private var untouchedSinceLaunch = true
    @Environment(\.scenePhase) private var scenePhase
    @State private var inboxPath: [HomeRoute] = []
    /// How much the system keeps free at the bottom of the screen.
    @State private var bottomInset: CGFloat = 0
    /// The keyboard is up.
    @State private var isTyping = false
    @State private var showSettings = false
    @State private var newTaskSeed: NewTaskSeed?
    @State private var isSettled: Bool

    init(appState: AppState) {
        self.appState = appState
        // `bootstrap()` has restored the cached list before this view exists, so the first frame is already the chat.
        let launch = HomeRoute.launch(
            assistantId: appState.launchConversationId, pendingDeepLink: appState.pendingDeepLinkConversationId)
        _homePath = State(initialValue: launch)
        _launchPath = State(initialValue: launch)
        _isSettled = State(initialValue: launch.isEmpty && appState.pendingDeepLinkConversationId == nil)
    }

    var body: some View {
        TabView(selection: $tab) {
            Tab(value: AppTab.home) {
                HomeShellView(
                    appState: appState,
                    path: $homePath,
                    onOpenSettings: { showSettings = true },
                    onNewTask: { newTaskSeed = NewTaskSeed() }
                )
                .background { HomeBarRoom(bottomInset: bottomInset) }
                .toolbarVisibility(.hidden, for: .tabBar)
            }
            Tab(value: AppTab.inbox) {
                NavigationStack(path: $inboxPath) {
                    TasksView(appState: appState)
                        .navigationDestination(for: HomeRoute.self) { route in
                            HomeDestination(appState: appState, route: route, path: $inboxPath)
                        }
                }
                .background { HomeBarRoom(bottomInset: bottomInset) }
                .toolbarVisibility(.hidden, for: .tabBar)
            }
        }
        // Its own bar in place of the system's, over every page of both places, chats included. The keyboard covers it.
        .overlay {
            HomeBar(
                tab: $tab, isWaiting: appState.board.counts.waiting > 0,
                onReopen: {
                    // The icon of the place one is in leads back to its first page.
                    switch tab {
                    case .home: homePath = []
                    case .inbox: inboxPath = []
                    }
                }
            )
            .frame(maxHeight: .infinity, alignment: .bottom)
            .padding(.bottom, bottomInset > 0 ? 0 : HomeBar.edge)
            // Into what the system keeps free for the home indicator, which is thinner than that.
            .offset(y: bottomInset > 0 ? HomeBar.edge : 0)
            .frame(maxWidth: .infinity)
            .background {
                HomeBarGround(isChat: isInChat, height: HomeBar.room(bottomInset: bottomInset) + bottomInset)
            }
            // The keyboard lets through what is under it.
            .opacity(isTyping ? 0 : 1)
            .animation(.easeOut(duration: 0.2), value: isTyping)
            .onGeometryChange(for: CGFloat.self) {
                $0.safeAreaInsets.bottom
            } action: {
                bottomInset = $0
            }
            .ignoresSafeArea(.keyboard)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
            isTyping = true
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            isTyping = false
        }
        // A launch into a chat: the bar's room is there a frame or two after the first, and the composer moves up for it.
        .opacity(isSettled ? 1 : 0)
        .background(Color(uiColor: ChatPalette.canvasBackground).ignoresSafeArea())
        .task {
            guard !isSettled else { return }
            try? await Task.sleep(for: .milliseconds(60))
            withAnimation(.easeOut(duration: 0.15)) { isSettled = true }
        }
        .environment(\.openNewTask) { newTaskSeed = $0 }
        .onChange(of: appState.launchConversationId) { _, id in
            // Also in place of what the launch opened, when that assistant turns out to be gone.
            guard untouchedSinceLaunch, let id, tab == .home, homePath.isEmpty || homePath == launchPath,
                !showSettings, newTaskSeed == nil, appState.pendingDeepLinkConversationId == nil,
                !launchPath.contains(where: { route in
                    appState.conversations.homeAssistants.contains { route == .conversation($0.id) }
                })
            else { return }
            launchPath = [.conversation(id)]
            withTransaction(\.disablesAnimations, true) { homePath = launchPath }
        }
        // Anything the person opens first wins over the launch's chat.
        .onChange(of: homePath) { _, path in
            if path != launchPath { untouchedSinceLaunch = false }
        }
        .onChange(of: tab) { untouchedSinceLaunch = false }
        .onChange(of: showSettings) { _, shown in if shown { untouchedSinceLaunch = false } }
        .onChange(of: newTaskSeed) { _, seed in if seed != nil { untouchedSinceLaunch = false } }
        .onChange(of: scenePhase) { _, phase in if phase == .background { untouchedSinceLaunch = false } }
        .sheet(isPresented: $showSettings) {
            NavigationStack {
                ConnectionSettingsView(appState: appState)
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) {
                            ConfirmButton(title: L10n.t("common.done")) { showSettings = false }
                        }
                    }
            }
        }
        .sheet(
            item: $newTaskSeed,
            // Asked for again while the last one was being started.
            onDismiss: { if appState.pendingNewTask != nil { newTaskSeed = NewTaskSeed() } }
        ) { seed in
            NewTaskSheet(appState: appState, seed: seed) { id, project in
                openOnHome(id, project: project, isSession: true)
            }
        }
        // A mention chip opens its conversation in the tab it was tapped in.
        .onChange(of: appState.pendingMentionConversationId) { _, target in
            guard let target else { return }
            switch tab {
            case .home: homePath = HomeRoute.afterMention(homePath, target: target)
            case .inbox: inboxPath = HomeRoute.afterMention(inboxPath, target: target)
            }
            appState.pendingMentionConversationId = nil
        }
        .onChange(of: appState.pendingDeepLinkConversationId, initial: true) { _, target in
            guard let target else { return }
            showSettings = false
            newTaskSeed = nil
            if target == InboxNotice.id {
                open(.inbox)
            } else {
                let conversation = appState.conversations.first { $0.id == target }
                openOnHome(target, project: conversation?.project, isSession: conversation?.kind == "session")
            }
            appState.pendingDeepLinkConversationId = nil
        }
        .onChange(of: appState.pendingNewTask, initial: true) { _, asked in
            guard asked != nil else { return }
            showSettings = false
            if newTaskSeed == nil { newTaskSeed = NewTaskSeed() }
        }
    }

    private var isInChat: Bool {
        if case .conversation = (tab == .home ? homePath : inboxPath).last { true } else { false }
    }

    /// Leaving a chat for another tab leaves it: back on this tab is its list. And the inbox opens on itself, not on a
    /// conversation left open in its stack.
    private func open(_ target: AppTab) {
        withTransaction(\.disablesAnimations, true) {
            switch tab {
            case .home: homePath = HomeRoute.leavingConversations(homePath)
            case .inbox: inboxPath = HomeRoute.leavingConversations(inboxPath)
            }
            if target == .inbox { inboxPath = [] }
        }
        tab = target
    }

    private func openOnHome(_ id: String, project: String?, isSession: Bool) {
        let inPlace = untouchedSinceLaunch && tab == .home
        tab = .home
        let path = HomeRoute.home(
            for: id, project: project, isSession: isSession, projects: appState.projects.map(\.id))
        // A notification tapped at launch replaces the launch's chat (or empty Home) in place rather than sliding
        // over it; any later one slides in as usual.
        if inPlace {
            withTransaction(\.disablesAnimations, true) { homePath = path }
        } else {
            homePath = path
        }
    }
}

/// What a route shows, the same in every tab's stack.
struct HomeDestination: View {
    @Bindable var appState: AppState
    let route: HomeRoute
    @Binding var path: [HomeRoute]

    var body: some View {
        switch route {
        case .project(let projectId):
            ProjectSessionsView(appState: appState, projectId: projectId)
        case .tasks(let shelf):
            TaskShelfView(appState: appState, shelf: shelf)
        case .toStart:
            ToStartView(appState: appState, onOpen: { path.append($0) })
        case .search(let search):
            SearchView(appState: appState, search: search)
        case .conversation(let conversationId, let jumpSeq, let title):
            ChatView(
                appState: appState,
                conversationId: conversationId,
                initialJumpSeq: jumpSeq,
                title: title
            )
            // Inside the id: another chat in its place is one coming on screen.
            .onAppear { appState.noteOpened(conversationId) }
            // A notification can swap the route at the same depth: the new chat starts over.
            .id("\(conversationId)-\(jumpSeq ?? 0)")
        }
    }
}
