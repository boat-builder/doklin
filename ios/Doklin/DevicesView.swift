import DoklinKit
import SwiftUI

/// The Macs, iPhones and browsers signed in to the workspace, each on a
/// sign-in of its own, so any one can be signed out without touching the
/// others — every one but this iPhone, which leaves by being removed from
/// it. This person's own, and to an owner other people's as well, under whose
/// they are. Another of one's own is added from the top, with a line that
/// works once. What the screen says is DoklinKit's `AccessWords`. The Mac's
/// page (src/CloudDevices.tsx: change both).
struct DevicesView: View {
    /// Whose part of other people's to bring into view.
    private let asked: String?
    @Environment(Workspaces.self) private var device
    @State private var model: PeopleModel
    @State private var whose: Whose
    @State private var question: Question?
    @State private var now = Clock.now

    init(workspace: Workspace, of person: String?) {
        asked = person
        _model = State(initialValue: PeopleModel(workspace: workspace))
        _whose = State(initialValue: person == nil ? .mine : .others)
    }

    private var workspace: Workspace { model.workspace }

    var body: some View {
        Group {
            if let people = model.people {
                ScrollViewReader { proxy in
                    list(people)
                        .revealing(model.deviceCode?.code, in: proxy)
                        .showing(asked, in: proxy)
                }
            } else {
                Asking(phase: model.phase, words: "Asking \(workspace.domain) about its devices…") { await model.load() }
            }
        }
        .navigationTitle("Devices")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if model.people != nil, model.deviceCode == nil {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        whose = .mine
                        Task { await model.addDevice() }
                    } label: {
                        Label("Add a device", systemImage: "plus")
                    }
                    .disabled(model.busy)
                    .accessibilityIdentifier("device-add")
                }
            }
        }
        .task { await model.load() }
        .ticking($now)
        .asking($question)
        .refusal($model.problem)
    }

    private func list(_ people: People) -> some View {
        let others = AccessWords.byPerson(people, people.devices, whose: \.memberId)
        let shown: Whose = others.isEmpty ? .mine : whose
        return List {
            Section {
            } header: {
                Intro(AccessWords.devicesLede(workspace.name))
            }
            if let code = model.deviceCode {
                OnceCard(
                    title: "Paste this line on the other device",
                    shown: code.blob,
                    copyLabel: "Copy the line",
                    words: [
                        "On a Mac or an iPhone, open Doklin and choose Join a workspace. It works once, for \(Clock.left(code.expiresAt, now: now)), and signs that device in as you.",
                        "This is the only time it is shown: \(workspace.domain) kept nothing but its fingerprint. Making another stops this one.",
                    ]
                ) {
                    model.deviceCode = nil
                    // The device may have joined meanwhile.
                    Task { await model.load() }
                }
            }
            if !others.isEmpty {
                WhosePicker(choices: [.mine, .others], whose: $whose, id: "devices-whose")
            }
            if shown == .mine {
                Section {
                    ForEach(people.devices.filter { $0.memberId == people.me }) { row($0, in: people, signsOut: true) }
                }
                Section("If you lose every device") {
                    Hint(AccessWords.loseEveryDevice(people, domain: workspace.domain))
                        .accessibilityIdentifier("lose-every-device")
                }
            } else {
                ForEach(others, id: \.person.id) { person, devices in
                    Section {
                        ForEach(devices) { row($0, in: people, signsOut: AccessWords.signsOut(devicesOf: person, in: people)) }
                    } header: {
                        PersonHeading(person: person)
                    }
                    .id(person.id)
                }
            }
        }
        .listStyle(.insetGrouped)
        .refreshable { await model.load() }
    }

    private func row(_ one: DeviceRecord, in people: People, signsOut: Bool) -> some View {
        let name = AccessWords.deviceName(one)
        let here = people.isThisDevice(one)
        return HStack(spacing: 4) {
            AccessLine(name: name, tags: here ? ["this \(device.kind)"] : [], line: AccessWords.deviceLine(one, now: now)) {
                Image(systemName: AccessWords.deviceKind(one).symbol)
                    .foregroundStyle(Theme.text2)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("device-\(name)")
            // Never this iPhone: signing it out would delete the copy being
            // looked at. Removing the workspace from this iPhone is how.
            if !here, signsOut {
                Button("Sign out") {
                    question = Question("Sign out \(one.deviceName?.isEmpty == false ? name : "that device")?", AccessWords.signOutText(workspace.name), button: "Sign out") {
                        await model.signOut(one)
                    }
                }
                .buttonStyle(.borderless)
                .disabled(model.busy)
            }
        }
    }
}

extension DeviceKind {
    /// Its picture, as the Mac's page draws one (src/cloudParts.tsx).
    var symbol: String {
        switch self {
        case .browser: return "macwindow"
        case .phone: return "iphone"
        case .tablet: return "ipad"
        case .mac: return "laptopcomputer"
        }
    }
}
