import SwiftUI

/// One opening of `NewTaskSheet`.
struct NewTaskSeed: Identifiable, Equatable {
    let id = UUID()
}

/// A task started by hand, which only a link, a shortcut or the icon's menu opens: a spacious composer, one flat inline property pill bar (project, worktree), and the
/// button that starts it. Who follows it up is not asked: the person's Gooko.
struct NewTaskSheet: View {
    @Bindable var appState: AppState
    let seed: NewTaskSeed
    /// Started: its conversation, and the project it is in, to go to.
    let onStarted: (_ conversation: String, _ project: String?) -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var text: String
    @State private var projectId = ""
    @State private var worktree = false
    /// It is being started: what is written goes no further, and nothing more goes in. Once started the page goes away as
    /// it is, and leaves what is asked for meanwhile to the next one.
    @State private var busy = false
    @State private var errorText: String?
    /// The link whose project is still to be found: it may only come with the connection.
    @State private var unplaced: NewTaskLink?
    @FocusState private var typing: Bool

    init(
        appState: AppState, seed: NewTaskSeed = NewTaskSeed(),
        onStarted: @escaping (_ conversation: String, _ project: String?) -> Void
    ) {
        self.appState = appState
        self.seed = seed
        self.onStarted = onStarted
        _text = State(initialValue: appState.draftStore.text(for: ComposerDraftStore.newSessionMessageKey))
    }

    private var project: ProjectInfo? { appState.projects.first { $0.id == projectId } }
    /// What a link asks for, unless a task is being started: then it waits.
    private var asked: NewTaskLink? { busy ? nil : appState.pendingNewTask }
    private var draft: Binding<String> {
        $text.typed(into: appState.draftStore, for: ComposerDraftStore.newSessionMessageKey)
    }
    private var typed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var canSubmit: Bool { !typed.isEmpty && !busy && appState.connectionStatus == .connected }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    TextField(L10n.t("tasks.newWhat"), text: draft, axis: .vertical)
                        .lineLimit(3...10)
                        .font(GookoFont.body)
                        .focused($typing)
                        .frame(minHeight: 80, alignment: .topLeading)
                        .sheetField()
                        .padding(.horizontal, PageMetrics.sheetBlockMargin)

                    // Flat inline property pill bar: project and worktree with zero disclosure tap.
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            Menu {
                                Button {
                                    projectId = ""
                                    worktree = false
                                } label: {
                                    if project == nil {
                                        Label(L10n.t("tasks.newNoProject"), icon: .checkmark1)
                                    } else {
                                        Text(L10n.t("tasks.newNoProject"))
                                    }
                                }
                                ForEach(appState.projects) { item in
                                    Button {
                                        pick(item)
                                    } label: {
                                        if item.id == projectId {
                                            Label(item.title, icon: .checkmark1)
                                        } else {
                                            Text(item.title)
                                        }
                                    }
                                }
                            } label: {
                                propertyPill(
                                    project?.title ?? L10n.t("newSession.project"),
                                    icon: project != nil ? .folder1Fill : .folder1,
                                    active: project != nil)
                            }

                            if project?.hasGit == true {
                                Button {
                                    worktree.toggle()
                                } label: {
                                    propertyPill(
                                        L10n.t("newSession.worktreeToggle"),
                                        icon: .branch,
                                        active: worktree)
                                }
                                .buttonStyle(.pressable)
                                .accessibilityAddTraits(worktree ? .isSelected : [])
                            }
                        }
                    }
                    .contentMargins(.horizontal, PageMetrics.sheetBlockMargin, for: .scrollContent)

                    if appState.connectionStatus != .connected {
                        Label(L10n.t("tasks.offlineDraftHint"), icon: .wifiOff)
                            .font(GookoFont.meta)
                            .foregroundStyle(.muted)
                            .padding(.horizontal, PageMetrics.sheetMargin)
                    }

                    if let errorText {
                        ProblemText(errorText)
                            .padding(.horizontal, PageMetrics.sheetMargin)
                    }
                }
                .padding(.top, 8)
                .padding(.bottom, 16)
                .disabled(busy)
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(L10n.t("tasks.new"))
            .navigationBarTitleDisplayMode(.inline)
            .sheetGround()
            .sheetClose(busy: busy, refused: errorText != nil) { dismiss() }
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    ConfirmButton(title: L10n.t("tasks.startAction"), busy: busy) { Task { await submit() } }
                        .disabled(!canSubmit)
                }
            }
            .onAppear {
                typing = true
            }
            .onChange(of: asked, initial: true) { _, link in
                if let link { take(link) }
            }
            .onChange(of: unplaced?.namedProject(in: appState.projects, all: appState.hostInfo != nil)) { _, named in
                if let named { place(named) }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private func propertyPill(_ title: String, icon: AppIcon, active: Bool) -> some View {
        Label(title, icon: icon)
            .font(GookoFont.secondaryMedium)
            .padding(.horizontal, 12)
            .frame(minHeight: GookoButton.pillMinHeight)
            .background(
                active ? Color(.tertiarySystemFill) : Color(.secondarySystemBackground),
                in: Capsule()
            )
            .foregroundStyle(active ? Color.primary : .muted)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
    }

    private func pick(_ project: ProjectInfo) {
        projectId = project.id
        worktree = project.worktree
    }

    /// Goes under what is written already, and changes no project chosen by hand. Starts nothing.
    private func take(_ link: NewTaskLink) {
        appState.pendingNewTask = nil
        draft.wrappedValue = ComposerDraftStore.joined(text, link.prompt)
        unplaced = link
        if link.cut { errorText = L10n.t("tasks.newLinkCut", NewTaskLink.promptMax) }
    }

    private func place(_ named: NewTaskLink.NamedProject) {
        unplaced = nil
        switch named {
        case .found(let id):
            if project == nil, let found = appState.projects.first(where: { $0.id == id }) { pick(found) }
        case .missing:
            if errorText == nil { errorText = L10n.t("tasks.newLinkProject") }
        }
    }

    private func submit() async {
        guard !typed.isEmpty, !busy else { return }
        // Before the words are read: the keyboard may write its own last one as it goes.
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        busy = true
        errorText = nil
        do {
            var params: [String: JSONValue] = ["message": .string(typed)]
            if let home = appState.homeConversationId { params["assistantConversationId"] = .string(home) }
            if let project {
                params["projectId"] = .string(project.id)
                if project.hasGit { params["worktree"] = .bool(worktree) }
            }
            let answer = try await appState.request(method: .sessionsCreate, params: params, timeout: .seconds(45))
            guard let id = answer?["id"]?.stringValue, !id.isEmpty else {
                errorText = L10n.t("error.newTaskNoId")
                busy = false
                return
            }
            appState.draftStore.clear(for: ComposerDraftStore.newSessionMessageKey)
            dismiss()
            onStarted(id, project?.id)
        } catch {
            errorText = error.textUnlessCancelled
            busy = false
        }
    }
}
