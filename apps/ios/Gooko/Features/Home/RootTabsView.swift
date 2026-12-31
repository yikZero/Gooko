import SwiftUI

/// The app's two places: the assistants, and every task (`TasksView`). Search is a page of either.
enum AppTab: Hashable, CaseIterable {
    case assistants, tasks
}

struct RootTabsView: View {
    @Bindable var appState: AppState
    /// Not restored across launches: a cold launch always opens the assistant last talked with.
    @State private var tab: AppTab = .assistants
    @State private var assistantsPath: [HomeRoute]
    /// What the launch opened by itself.
    @State private var launchPath: [HomeRoute]
    /// Nothing opened, switched or sent to the background since launch. A launch that found no assistant yet (first
    /// pairing, a purged cache) opens one once the list arrives; a notification tapped at launch replaces what is on
    /// screen in place.
    @State private var untouchedSinceLaunch = true
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var colorScheme
    @State private var tasksPath: [HomeRoute] = []
    /// How much the system keeps free at the bottom of the screen.
    @State private var bottomInset: CGFloat = 0
    /// The keyboard is up.
    @State private var isTyping = false
    @State private var opened = 0
    @State private var showSettings = false
    @State private var newTaskSeed: NewTaskSeed?
    @State private var isSettled: Bool

    init(appState: AppState) {
        self.appState = appState
        // `bootstrap()` has restored the cached list before this view exists, so the first frame is already the chat.
        let launch = HomeRoute.launch(
            assistantId: appState.launchConversationId, pendingDeepLink: appState.pendingDeepLinkConversationId)
        _assistantsPath = State(initialValue: launch)
        _launchPath = State(initialValue: launch)
        _isSettled = State(initialValue: launch.isEmpty && appState.pendingDeepLinkConversationId == nil)
    }

    var body: some View {
        TabView(selection: $tab) {
            Tab(value: AppTab.assistants) {
                HomeShellView(
                    appState: appState,
                    path: $assistantsPath,
                    onOpenSettings: { showSettings = true }
                )
                .background { HomeBarRoom(bottomInset: bottomInset) }
                .toolbarVisibility(.hidden, for: .tabBar)
            }
            Tab(value: AppTab.tasks) {
                NavigationStack(path: $tasksPath) {
                    TasksView(appState: appState)
                        .navigationDestination(for: HomeRoute.self) { route in
                            HomeDestination(appState: appState, route: route, place: .tasks, path: $tasksPath)
                        }
                }
                .background { HomeBarRoom(bottomInset: bottomInset) }
                .toolbarVisibility(.hidden, for: .tabBar)
            }
        }
        // Its own bar in place of the system's, over every page of both places, chats included. The keyboard covers it.
        .overlay {
            HomeBar(
                tab: $tab,
                asks: AppTab.asks(
                    open: tab, path: openPath, assistants: appState.conversations.homeAssistants, tasks: appState.tasks),
                opened: opened,
                onReopen: {
                    // The icon of the place one is in leads back to its first page.
                    switch tab {
                    case .assistants: assistantsPath = []
                    case .tasks: tasksPath = []
                    }
                },
                assistantMenu: AssistantMenu.make(
                    assistants: appState.conversations.homeAssistants,
                    avatars: { id in appState.assistants.first { $0.conversationId == id }?.avatar },
                    open: openChat, colorScheme: colorScheme
                ) { open(.assistants, path: [.conversation($0)], inPlace: true) }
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
        .onChange(of: appState.launchConversationId) { _, id in
            // Also in place of what the launch opened, when that assistant turns out to be gone.
            guard untouchedSinceLaunch, let id, tab == .assistants,
                assistantsPath.isEmpty || assistantsPath == launchPath,
                !showSettings, newTaskSeed == nil, appState.pendingDeepLinkConversationId == nil,
                !launchPath.contains(where: { route in
                    appState.conversations.homeAssistants.contains { route == .conversation($0.id) }
                })
            else { return }
            launchPath = [.conversation(id)]
            withTransaction(\.disablesAnimations, true) { assistantsPath = launchPath }
        }
        // Anything the person opens first wins over the launch's chat.
        .onChange(of: assistantsPath) { _, path in
            if path != launchPath { untouchedSinceLaunch = false }
        }
        .onChange(of: tab) { untouchedSinceLaunch = false }
        .onChange(of: showSettings) { _, shown in if shown { untouchedSinceLaunch = false } }
        .onChange(of: newTaskSeed) { _, seed in if seed != nil { untouchedSinceLaunch = false } }
        .onChange(of: scenePhase) { _, phase in if phase == .background { untouchedSinceLaunch = false } }
        .sheet(isPresented: $showSettings) {
            NavigationStack {
                ConnectionSettingsView(appState: appState)
                    .sheetClose { showSettings = false }
            }
        }
        .sheet(
            item: $newTaskSeed,
            // Asked for again while the last one was being started.
            onDismiss: { if appState.pendingNewTask != nil { newTaskSeed = NewTaskSeed() } }
        ) { seed in
            NewTaskSheet(appState: appState, seed: seed) { id, _ in
                open(.tasks, path: [.conversation(id)])
            }
        }
        // A mention chip opens its conversation in the tab it was tapped in.
        .onChange(of: appState.pendingMentionConversationId) { _, target in
            guard let target else { return }
            switch tab {
            case .assistants: assistantsPath = HomeRoute.afterMention(assistantsPath, target: target)
            case .tasks: tasksPath = HomeRoute.afterMention(tasksPath, target: target)
            }
            appState.pendingMentionConversationId = nil
        }
        .onChange(of: appState.pendingDeepLinkConversationId, initial: true) { _, target in
            guard let target else { return }
            showSettings = false
            newTaskSeed = nil
            if target == InboxNotice.id {
                open(.tasks, path: [])
            } else {
                open(.place(of: target), path: [.conversation(target)])
            }
            appState.pendingDeepLinkConversationId = nil
        }
        .onChange(of: appState.pendingNewTask, initial: true) { _, asked in
            guard asked != nil else { return }
            showSettings = false
            if newTaskSeed == nil { newTaskSeed = NewTaskSeed() }
        }
    }

    private var isInChat: Bool { openChat != nil }

    private var openChat: String? {
        if case .conversation(let id, _, _) = openPath.last { id } else { nil }
    }

    private var openPath: [HomeRoute] { tab == .assistants ? assistantsPath : tasksPath }

    /// Opens what a notification, a link or a new task leads to, in its place. The other place stays as it is, as when its
    /// icon is tapped. (A stack emptied off screen does not draw the list under it once it is back.)
    private func open(_ target: AppTab, path: [HomeRoute], inPlace: Bool = false) {
        // Over a chat of the same place it slides in. In the other place, and in place of what the launch opened by itself,
        // it is simply there.
        withTransaction(\.disablesAnimations, inPlace || untouchedSinceLaunch || tab != target) {
            switch target {
            case .assistants: assistantsPath = path
            case .tasks: tasksPath = path
            }
        }
        tab = target
        opened += 1
    }
}

/// What a route shows, the same in every tab's stack.
struct HomeDestination: View {
    @Bindable var appState: AppState
    let route: HomeRoute
    let place: AppTab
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
                title: title,
                place: place,
                onFinished: { path = HomeRoute.leavingFinished(path, task: conversationId) }
            )
            // Inside the id: another chat in its place is one coming on screen.
            .onAppear { appState.noteOpened(conversationId) }
            // A notification can swap the route at the same depth: the new chat starts over.
            .id("\(conversationId)-\(jumpSeq ?? 0)")
        }
    }
}
