---
paths:
  - "tests/**"
  - "test/**"
  - "**/*.test.*"
  - "**/*.spec.*"
  - "**/*Tests*/**"
---

# Testing Rules

These rules apply when reading or modifying test files.

---

## Unit Test Structure
- One test class/module per production class/module being tested
- Use descriptive test names: `MethodName_Scenario_ExpectedResult` or your project's convention
- Arrange/Act/Assert (or Given/When/Then) — keep each section visually separated
- Each test tests ONE behavior — if you need multiple asserts, they should all verify the same behavior

## What to unit test
- Happy path first, then edge cases
- Test behavior, not implementation — assert on outcomes, not internal method calls
- For services: test through the public interface, mock only external dependencies (DB, HTTP, file I/O)
- For controllers/handlers: test status codes, response shapes, and authorization
- Every new public method/endpoint gets at least one test

## What NOT to do in unit tests
- Don't mock internal project classes — only mock external boundaries
- Don't test trivial getters/setters or auto-generated code
- Don't add tests for code you didn't change (unless the story specifically asks)
- Don't use sleep/delay in tests — use async patterns or test clocks
- Don't skip flaky tests — fix them or delete them

---

## Integration Tests

Integration tests verify that components work together through real interactions.

### When to write integration tests
Only where parts meet (`rules/test-philosophy.md`, "Three Levels of Testing"):
- A database (queries, schema, migrations)
- An API or another external system (HTTP, message queues)
- Files and file storage
- Another program

### How to write integration tests
- One test per meeting point and way it can fail
- Use real dependencies where practical — test databases, emulators, in-memory providers
- Leave the business cases to the unit tests that already prove them
- Test error paths: what happens when a dependency fails?
- Test data integrity: does the data survive the full round trip?
- Clean up test data — each test starts with a known state

### Integration test naming
- `Feature_Scenario_ExpectedOutcome` for feature-level tests
- `ComponentA_To_ComponentB_Scenario_ExpectedOutcome` for interaction tests
- Example: `DocumentUpload_ValidPdf_ProcessedAndSearchable`
- Example: `OrderService_To_PaymentGateway_InsufficientFunds_ReturnsDeclined`

---

## Acceptance Tests

Acceptance tests verify the feature works as the user expects — derived from the story's acceptance criteria and their proofs.

### When to write acceptance tests
- Acceptance is not a fourth level: each criterion of the story maps to one proof, at the lowest level that can prove it (`rules/test-philosophy.md`, "Three Levels of Testing")
- A business rule or edge case is proven by a unit test
- API features: a criterion about the endpoint's real request and response is proven by an integration test
- A UI criterion maps to a screen test (the screen on its own, what is behind it faked) unless it is a critical journey
- Only a critical journey gets an end-to-end test

### How to write acceptance tests
- Write from the user's perspective, not the developer's
- Test the golden path: "User does X → sees Y"
- Cover critical edge cases (empty state, error state, boundary values)
- Test authorization: right user can access, wrong user cannot
- Use descriptive names that read like requirements:
  - `User_CanUploadDocument_AndSearchByContent`
  - `Admin_CanDeleteUser_RegularUser_CanNot`

---

## Regression Guards

When modifying existing code:

- Run the full test suite — not just tests for the changed code
- If an existing test breaks and it's unrelated to your feature, that's a regression — fix it
- A change does not by itself get a new end-to-end test (`rules/test-philosophy.md`, "Three Levels of Testing")
- Never delete a passing test to make your feature "work"
- If a test needs to change because behavior intentionally changed, update the test AND document why

---

## Where to find stack-specific conventions
Read `tasks/lessons.md` — it defines the test framework (xUnit, Jest, pytest, etc.), assertion style, mocking libraries, test commands, and any project-specific patterns.
