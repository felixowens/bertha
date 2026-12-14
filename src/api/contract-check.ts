// Compile-time proof that the server's wire types (generated from Rust by ts-rs)
// match src/contract. Nothing here runs: if the server drifts from the contract,
// `npx tsc --noEmit -p tsconfig.app.json` fails on the line that drifted. It also proves
// that each route in routes.ts replies with what `Backend` promises; that the server's
// real replies fit is e2e/contract.spec.ts's job.
//
// Regenerate with `npm run gen:types` after changing server/crates/bertha-core.
import type * as C from "../contract/domain"
import type * as P from "../contract/pages"
import type * as A from "../contract/actions"
import type * as G from "./generated/api"
import type { Route, Wired, routes } from "./routes"

/**
 * Each type is assignable to the other, they have the same keys, and neither has `any`
 * hiding in it, which is assignable to anything. The keys catch an optional field one
 * side has and the other doesn't, which assignability alone lets through.
 */
type Same<X, Y> = true extends HasAny<X> | HasAny<Y>
  ? false
  : [X] extends [Y]
    ? [Y] extends [X]
      ? SameKeys<X, Y>
      : false
    : false
type SameKeys<X, Y, D extends 0[] = []> = D["length"] extends 6
  ? true
  : [keyof X] extends [keyof Y]
    ? [keyof Y] extends [keyof X]
      ? DeepKeys<X, Y, D>
      : false
    : false
/** The same keys all the way down (six levels), through objects and arrays. Brackets keep a union whole. */
type DeepKeys<X, Y, D extends 0[]> = [X] extends [readonly (infer A)[]]
  ? [Y] extends [readonly (infer B)[]]
    ? SameKeys<A, B, [...D, 0]>
    : false
  : [X] extends [object]
    ? [Y] extends [object]
      ? false extends {
          [K in keyof X & keyof Y]-?: SameKeys<NonNullable<X[K]>, NonNullable<Y[K]>, [...D, 0]>
        }[keyof X & keyof Y]
        ? false
        : true
      : true
    : true
type HasAny<T> = 0 extends 1 & T ? true : T extends (infer U)[] ? HasAny<U> : T extends object ? { [K in keyof T]-?: HasAny<T[K]> }[keyof T] : false
const same = <X, Y>(proof: Same<X, Y>) => proof

type Ready<L> = L extends { status: "ready"; data: infer T } ? T : never
type Value<M extends keyof A.Backend> = Extract<Awaited<ReturnType<A.Backend[M]>>, { ok: true }>["value"]
type FailureOf<M extends keyof A.Backend> = Awaited<ReturnType<A.Backend[M]>> extends infer R ? (R extends { ok: false; failure: infer F } ? F : never) : never

// ── Domain ──────────────────────────────────────────────────────────────
same<G.TimeRange, C.TimeRange>(true)
same<G.Environment, C.Environment>(true)
same<G.Level, C.Level>(true)
same<G.TimeSeries, C.TimeSeries>(true)
same<G.LevelSeries, C.LevelSeries>(true)
same<G.Kpi, C.Kpi>(true)
same<G.Person, C.Person>(true)
same<G.Runtime, C.Runtime>(true)
same<G.ProjectHealth, C.ProjectHealth>(true)
same<G.Project, C.Project>(true)
same<G.ProjectSetup, C.ProjectSetup>(true)
same<G.IssueStatus, C.IssueStatus>(true)
same<G.Snooze, C.Snooze>(true)
same<G.IssueSummary, C.IssueSummary>(true)
same<G.TagKey, C.TagKey>(true)
same<G.TagBreakdown, C.TagBreakdown>(true)
same<G.Activity, C.Activity>(true)
same<G.Issue, C.Issue>(true)
same<G.Triage, C.Triage>(true)
same<G.StackFrame, C.StackFrame>(true)
same<G.Breadcrumb, C.Breadcrumb>(true)
same<G.AffectedUser, C.AffectedUser>(true)
same<G.Event, C.Event>(true)
same<G.EventCursor, C.EventCursor>(true)
same<G.Release, C.Release>(true)
same<G.MonitorState, C.MonitorState>(true)
same<G.Monitor, C.Monitor>(true)
same<G.UptimeCheck, C.UptimeCheck>(true)
same<G.Incident, C.Incident>(true)
same<G.Member, C.Member>(true)
same<G.AccessToken, C.AccessToken>(true)
same<G.AgentReport, C.AgentReport>(true)
same<G.AlertDestination, C.AlertDestination>(true)
same<G.AlertTrigger, C.AlertTrigger>(true)
same<G.AlertRule, C.AlertRule>(true)
same<G.AlertDelivery, C.AlertDelivery>(true)
same<G.IssueFilter, C.IssueFilter>(true)
same<G.SavedView, C.SavedView>(true)
same<G.LiveEvent, C.LiveEvent>(true)
same<G.LogLevel, C.LogLevel>(true)
same<G.LogLine, C.LogLine>(true)
same<G.LogRange, C.LogRange>(true)
same<G.LogFilter, C.LogFilter>(true)
same<G.LogVolume, C.LogVolume>(true)
same<G.LogDrop, C.LogDrop>(true)
same<G.LogList, C.LogList>(true)
same<G.LogPattern, C.LogPattern>(true)
same<G.LogPatternList, C.LogPatternList>(true)
same<G.EventLogs, C.EventLogs>(true)
same<G.LogMatch, C.LogMatch>(true)
same<G.ProjectLogSettings, C.ProjectLogSettings>(true)
same<G.LogUsage, C.LogUsage>(true)
same<G.InboundFilter, C.InboundFilter>(true)
same<G.ProjectFilters, C.ProjectFilters>(true)
same<G.FilteredSample, C.FilteredSample>(true)
same<G.FilterUsage, C.FilterUsage>(true)

// ── Pages ───────────────────────────────────────────────────────────────
same<G.ShellData, Ready<P.AppShell>>(true)
same<G.OverviewData, Ready<P.OverviewPage>>(true)
same<G.ProjectsData, Ready<P.ProjectsPage>>(true)
same<G.IssueList, Ready<P.IssuesPage["list"]>>(true)
same<G.IssueDetail, Ready<P.IssueDetailPage>>(true)
same<G.ReleaseList, Ready<P.ReleasesPage["list"]>>(true)
same<G.ReleaseDetail, Ready<P.ReleaseDetailPage>>(true)
same<G.UptimeData, Ready<P.UptimePage>>(true)
same<G.MonitorDetail, Ready<P.MonitorDetailPage>>(true)
same<G.ProjectSettings, Ready<P.ProjectSettingsPage>>(true)
same<G.AlertsData, Ready<P.AlertsPage>>(true)
same<G.TeamData, Ready<P.TeamPage>>(true)
same<G.AgentsData, Ready<P.AgentsPage>>(true)
same<G.InviteData, Ready<P.AcceptInvitePage>>(true)

// ── Backend operations: inputs, values and named failures ─────────────
same<G.IssueChange, A.IssueChange>(true)
same<G.TriageInput, A.TriageInput>(true)
same<G.TriageInput, Parameters<A.Backend["updateTriage"]>[1]>(true)
same<G.StartTriageInput["takeOver"], Parameters<A.Backend["startTriage"]>[1]>(true)
same<G.MonitorInput, A.MonitorInput>(true)
same<G.AlertRuleInput, A.AlertRuleInput>(true)
same<G.DestinationInput, A.DestinationInput>(true)
same<G.CreateProjectInput, Parameters<A.Backend["createProject"]>[0]>(true)
same<G.ProjectInput, A.ProjectInput>(true)
same<G.ProjectInput, Parameters<A.Backend["updateProject"]>[1]>(true)
same<G.MergeIssuesInput["sourceIds"], Parameters<A.Backend["mergeIssues"]>[1]>(true)
same<G.InviteInput, Parameters<A.Backend["inviteMember"]>[0]>(true)
same<G.EventAt, Awaited<ReturnType<A.Backend["getEvent"]>>>(true)
same<G.EventTrace | null, Awaited<ReturnType<A.Backend["getTrace"]>>>(true)
same<G.TraceSpan, C.TraceSpan>(true)
same<G.EventLogs | null, Awaited<ReturnType<A.Backend["getEventLogs"]>>>(true)
same<G.LogQuery["filter"], Parameters<A.Backend["listLogs"]>[0]>(true)
same<G.LogQuery["page"], Parameters<A.Backend["listLogs"]>[1]>(true)
same<G.LogList, Awaited<ReturnType<A.Backend["listLogs"]>>>(true)
same<G.LogFilter, Parameters<A.Backend["listLogPatterns"]>[0]>(true)
same<G.LogPatternList, Awaited<ReturnType<A.Backend["listLogPatterns"]>>>(true)
same<G.EmailLinkHandoff, A.EmailLinkHandoff>(true)
same<G.CreatedProject, Value<"createProject">>(true)
same<G.Delivered, Value<"testDestination">>(true)
same<G.Project, Value<"updateProject">>(true)
same<G.UptimeCheck, Value<"checkMonitorNow">>(true)
same<G.DestinationDeleted, Value<"deleteDestination">>(true)
same<G.Issue, Value<"mergeIssues">>(true)
same<G.Triage, Value<"startTriage">>(true)
same<G.Triage, Value<"updateTriage">>(true)
same<G.Member, Value<"resendInvite">>(true)
same<G.CreatedToken, Value<"createAccessToken">>(true)
same<G.CreateAccessTokenInput["name"], Parameters<A.Backend["createAccessToken"]>[0]>(true)
same<G.AgentReportDoneInput["done"], Parameters<A.Backend["setAgentReportDone"]>[1]>(true)
same<G.AgentReportDoneInput["outcome"], Parameters<A.Backend["setAgentReportDone"]>[2]>(true)
same<G.AgentReportDoneInput["note"], Parameters<A.Backend["setAgentReportDone"]>[3]>(true)
same<null, Value<"setAgentReportDone">>(true)

// ── Routes: every request's reply is what the contract says it returns ──
type ReplyOf<M extends Wired> = ReturnType<(typeof routes)[M]> extends Route<infer R> ? R : never
type RouteReplies = { [M in Wired]: Same<ReplyOf<M>, Awaited<ReturnType<A.Backend[M]>>> }
const routeReplies = <T extends Record<Wired, true>>(proof: T) => proof
routeReplies({} as RouteReplies)

same<G.UpdateIssuesFailure, FailureOf<"updateIssues">>(true)
same<G.AddIssueNoteFailure, FailureOf<"addIssueNote">>(true)
same<G.StartTriageFailure, FailureOf<"startTriage">>(true)
same<G.UpdateTriageFailure, FailureOf<"updateTriage">>(true)
same<G.CreateProjectFailure, FailureOf<"createProject">>(true)
same<G.RotateIngestKeyFailure, FailureOf<"rotateIngestKey">>(true)
same<G.DeleteProjectFailure, FailureOf<"deleteProject">>(true)
same<G.UpdateProjectFailure, FailureOf<"updateProject">>(true)
same<G.DeleteMonitorFailure, FailureOf<"deleteMonitor">>(true)
same<G.CheckMonitorNowFailure, FailureOf<"checkMonitorNow">>(true)
same<G.DeleteDestinationFailure, FailureOf<"deleteDestination">>(true)
same<G.MergeIssuesFailure, FailureOf<"mergeIssues">>(true)
same<G.ResendInviteFailure, FailureOf<"resendInvite">>(true)
same<G.SaveMonitorFailure, FailureOf<"saveMonitor">>(true)
same<G.SaveAlertRuleFailure, FailureOf<"saveAlertRule">>(true)
same<G.DeleteAlertRuleFailure, FailureOf<"deleteAlertRule">>(true)
same<G.SaveDestinationFailure, FailureOf<"saveDestination">>(true)
same<G.TestDestinationFailure, FailureOf<"testDestination">>(true)
same<G.InviteMemberFailure, FailureOf<"inviteMember">>(true)
same<G.UpdateMemberAccessFailure, FailureOf<"updateMemberAccess">>(true)
same<G.RemoveMemberFailure, FailureOf<"removeMember">>(true)
same<G.AcceptInviteFailure, FailureOf<"acceptInvite">>(true)
same<G.SignInFailure, FailureOf<"signIn">>(true)
same<G.CreateAccessTokenFailure, FailureOf<"createAccessToken">>(true)
same<G.RevokeAccessTokenFailure, FailureOf<"revokeAccessToken">>(true)
same<G.SetAgentReportDoneFailure, FailureOf<"setAgentReportDone">>(true)
