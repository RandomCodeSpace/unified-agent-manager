---

description: "Task list for the monthly report"
---

# Tasks: Monthly report

**Input**: Design documents from `/specs/002-report/`

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (e.g., US1, US2, US3)

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Project initialization and basic structure

- [x] T001 Create project structure per implementation plan
- [X] T002 Initialize Go project with chi dependencies
- [x] T003 [P] Configure linting and formatting tools

---

## Phase 2: User Story 1 - Export a month (Priority: P1) 🎯 MVP

**Goal**: A bookkeeper exports one month.

### Implementation for User Story 1

- [x] T004 [P] [US1] Create Transaction model in internal/report/model.go
- [ ] T005 [US1] Implement export in internal/report/export.go (depends on T004)

**Checkpoint**: At this point, User Story 1 should be fully functional and testable independently

---

## Phase 3: User Story 2 - Email the report (Priority: P2)

- [ ] T006 [P] [US2] Add mailer in internal/report/mail.go
- [~] T007 [US2] Wire the mailer
- [x](https://example.com/not-a-task)

## Phase 4: Polish & Cross-Cutting Concerns

- [x] T008 [P] Documentation updates in docs/

## Dependencies & Execution Order

- **Setup (Phase 1)**: No dependencies - can start immediately

## Phase 5: Convergence

- [ ] T009 CRITICAL Quote fields per FR-003 (missing)
- [x] T010 Total categories per FR-001 (partial)
