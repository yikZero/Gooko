import SwiftUI

/// "Later": until when a task is set aside, and one optional line on why. The times are worked out once, as the sheet
/// opens (`TaskParkTimes`). It stays until the server has set the task aside. Refused, it says why and keeps the note.
struct TaskParkSheet: View {
    let task: TaskInfo
    let appState: AppState
    let desk: TaskDesk
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var note = ""
    @State private var picking = false
    @State private var picked: Date
    /// The time that was tapped, until the server has answered.
    @State private var asked: Date?
    @State private var errorText: String?
    private let times: TaskParkTimes

    init(task: TaskInfo, appState: AppState, desk: TaskDesk) {
        self.task = task
        self.appState = appState
        self.desk = desk
        let times = TaskParkTimes.at(Date())
        self.times = times
        _picked = State(initialValue: times.tomorrowMorning)
    }

    var body: some View {
        NavigationStack {
            GookoForm {
                Section {
                    TextField(L10n.t("tasks.parkNote"), text: $note)
                        .font(GookoFont.body)
                        .submitLabel(.done)
                        .disabled(asked != nil)
                        .sheetField()
                } header: {
                    gookoSectionHeader(task.title)
                }
                Section {
                    if let later = times.laterToday {
                        choice(L10n.t("tasks.park.laterToday"), at: later)
                    }
                    choice(L10n.t("tasks.park.tomorrow"), at: times.tomorrowMorning)
                    choice(L10n.t("tasks.park.nextWeek"), at: times.nextWeek)
                    Button {
                        guard asked == nil else { return }
                        if reduceMotion {
                            picking.toggle()
                        } else {
                            withAnimation(.snappy(duration: 0.22)) { picking.toggle() }
                        }
                    } label: {
                        Text(L10n.t("tasks.park.pick"))
                            .font(GookoFont.body)
                            .foregroundStyle(.primary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    if picking {
                        DatePicker(
                            L10n.t("tasks.park.pick"), selection: $picked, in: Date()...,
                            displayedComponents: [.date, .hourAndMinute]
                        )
                        .datePickerStyle(.graphical)
                        .labelsHidden()
                        .disabled(asked != nil)
                        Button {
                            park(picked)
                        } label: {
                            Text(L10n.t("tasks.park.confirm"))
                                .font(GookoFont.bodyMedium)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .overlay(alignment: .trailing) { spinner(for: picked) }
                                .contentShape(Rectangle())
                        }
                    }
                }
            }
            .navigationTitle(L10n.t("tasks.parkTitle"))
            .navigationBarTitleDisplayMode(.inline)
            .sheetClose(busy: asked != nil, refused: errorText != nil) { dismiss() }
            // Over the bottom, so that no row moves for it.
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if let errorText {
                    ProblemText(errorText)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, PageMetrics.sheetMargin)
                        .padding(.vertical, 10)
                        .background(Color(uiColor: PageMetrics.sheetGround))
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    /// One of the ready times: its name, and when that is.
    private func choice(_ title: String, at date: Date) -> some View {
        Button {
            park(date)
        } label: {
            NamedRow(title: title) {
                Text(TaskText.time(TaskParkTimes.millis(date)))
                    .font(GookoFont.bodyDigits)
                    .foregroundStyle(.muted)
                    .opacity(asked == date ? 0 : 1)
                    .overlay(alignment: .trailing) { spinner(for: date) }
            }
            .contentShape(Rectangle())
        }
    }

    @ViewBuilder private func spinner(for date: Date) -> some View {
        if asked == date { ProgressView().controlSize(.small) }
    }

    private func park(_ until: Date) {
        // The times are not disabled meanwhile, which would fade the one that turns.
        guard asked == nil else { return }
        // Before the note is read: the keyboard may write its own last word as it goes.
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        let isAsked = desk.park(
            appState, task, until: until, note: note, then: { dismiss() },
            refused: { reason in
                errorText = reason
                asked = nil
            })
        guard isAsked else { return }
        errorText = nil
        asked = until
    }
}
