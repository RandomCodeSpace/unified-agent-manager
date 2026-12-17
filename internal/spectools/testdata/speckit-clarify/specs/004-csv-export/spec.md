# Feature Specification: CSV export

**Feature Branch**: `004-csv-export`

**Created**: 2026-12-10

**Status**: Draft

**Input**: User description: "Export a month of transactions as CSV"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Export a month (Priority: P1)

A bookkeeper exports one month of transactions to a CSV file.

**Why this priority**: Month-end reporting depends on it.

**Acceptance Scenarios**:

1. **Given** a month with transactions, **When** the user exports it, **Then** a CSV file downloads with one row per transaction.

### User Story 2 - Choose columns (Priority: P2)

The bookkeeper picks which columns the file holds.

### Edge Cases

- What happens when the month has no transactions?

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST export every transaction of the chosen month.
- **FR-002**: System MUST write dates as [NEEDS CLARIFICATION: Which date format, ISO 8601 or the user's locale?]
- **FR-003**: System MUST quote fields that hold commas.
- **FR-004**: System MUST limit exports to [NEEDS CLARIFICATION: maximum rows per file not specified]

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A month of 10,000 transactions exports in under 5 seconds.
