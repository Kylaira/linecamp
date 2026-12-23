import AppIntents
import Foundation

nonisolated struct ThreadEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Thread"
  static let defaultQuery = ThreadEntityQuery()

  let id: String
  let environmentId: String
  let threadId: String
  let title: String
  let detail: String

  init(_ thread: LCIntentCatalog.Thread) {
    id = LCEntityID.make(thread.environmentId, thread.threadId)
    environmentId = thread.environmentId
    threadId = thread.threadId
    detail = [thread.projectTitle, thread.environmentLabel].compactMap { $0 }.joined(separator: " · ")
    title = thread.title
  }

  /// For a widget button, which knows the thread but not its picker details.
  init(environmentId: String, threadId: String, title: String) {
    self.init(
      LCIntentCatalog.Thread(
        environmentId: environmentId, threadId: threadId, title: title, projectTitle: nil,
        environmentLabel: ""))
  }

  var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(title: "\(title)", subtitle: "\(detail)")
  }
}

nonisolated struct ThreadEntityQuery: EntityStringQuery {
  private func all() -> [ThreadEntity] { LCIntentCatalog.load().threads.map(ThreadEntity.init) }

  func entities(for identifiers: [ThreadEntity.ID]) async throws -> [ThreadEntity] {
    LCEntityID.resolve(identifiers, known: all()) {
      ThreadEntity(
        LCIntentCatalog.Thread(environmentId: $0, threadId: $1, title: "Thread", environmentLabel: ""))
    }
  }

  func entities(matching string: String) async throws -> [ThreadEntity] {
    all().filter { lcMatches(string, $0.title, $0.detail) }
  }

  func suggestedEntities() async throws -> [ThreadEntity] { all() }
}

@available(iOS 18.0, *)
extension ThreadEntity: IndexedEntity {}

nonisolated struct ProjectEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Project"
  static let defaultQuery = ProjectEntityQuery()

  let id: String
  let environmentId: String
  let projectId: String
  let title: String
  let environmentLabel: String

  init(_ project: LCIntentCatalog.Project) {
    id = LCEntityID.make(project.environmentId, project.projectId)
    environmentId = project.environmentId
    projectId = project.projectId
    title = project.title
    environmentLabel = project.environmentLabel
  }

  var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(title: "\(title)", subtitle: "\(environmentLabel)")
  }
}

nonisolated struct ProjectEntityQuery: EntityStringQuery {
  private func all() -> [ProjectEntity] { LCIntentCatalog.load().projects.map(ProjectEntity.init) }

  func entities(for identifiers: [ProjectEntity.ID]) async throws -> [ProjectEntity] {
    LCEntityID.resolve(identifiers, known: all()) {
      ProjectEntity(
        LCIntentCatalog.Project(environmentId: $0, projectId: $1, title: "Project", environmentLabel: ""))
    }
  }

  func entities(matching string: String) async throws -> [ProjectEntity] {
    all().filter { lcMatches(string, $0.title, $0.environmentLabel) }
  }

  func suggestedEntities() async throws -> [ProjectEntity] { all() }
}

nonisolated struct ScheduledTaskEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Scheduled Task"
  static let defaultQuery = ScheduledTaskEntityQuery()

  let id: String
  let environmentId: String
  let taskId: String
  let title: String
  let environmentLabel: String

  init(_ task: LCIntentCatalog.ScheduledTask) {
    id = LCEntityID.make(task.environmentId, task.taskId)
    environmentId = task.environmentId
    taskId = task.taskId
    title = task.title
    environmentLabel = task.environmentLabel
  }

  init(environmentId: String, taskId: String, title: String) {
    self.init(
      LCIntentCatalog.ScheduledTask(
        environmentId: environmentId, taskId: taskId, title: title, environmentLabel: ""))
  }

  var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(title: "\(title)", subtitle: "\(environmentLabel)")
  }
}

nonisolated struct ScheduledTaskEntityQuery: EntityStringQuery {
  private func all() -> [ScheduledTaskEntity] {
    LCIntentCatalog.load().scheduledTasks.map(ScheduledTaskEntity.init)
  }

  func entities(for identifiers: [ScheduledTaskEntity.ID]) async throws -> [ScheduledTaskEntity] {
    LCEntityID.resolve(identifiers, known: all()) {
      ScheduledTaskEntity(
        LCIntentCatalog.ScheduledTask(environmentId: $0, taskId: $1, title: "Scheduled task", environmentLabel: ""))
    }
  }

  func entities(matching string: String) async throws -> [ScheduledTaskEntity] {
    all().filter { lcMatches(string, $0.title, $0.environmentLabel) }
  }

  func suggestedEntities() async throws -> [ScheduledTaskEntity] { all() }
}
