# Assessment API reference

Base path `/api/v1/assessment` (Assessment Service, port 4002). Every endpoint requires
`Authorization: Bearer <access token>` and the **ADMIN** or **FACULTY** role. Responses use the
standard envelope (`{ success, data, message }` / `{ success: false, error: { code, message, details } }`).
Unknown body fields and query parameters are rejected with 400 `VALIDATION_ERROR`.

## Questions

| Method & path           | Purpose                                                                                                                                                 |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /questions`        | list; query `page`, `pageSize` (≤100), `courseCode`, `coCode`, `bloomLevel`, `difficulty`, `search`, `mine=true`                                        |
| `POST /questions`       | create (201)                                                                                                                                            |
| `GET /questions/:id`    | read                                                                                                                                                    |
| `PUT /questions/:id`    | replace (author or ADMIN). 409 `RESOURCE_IN_USE` while a paper using it awaits moderation, or when changing the course of a question that is in a paper |
| `DELETE /questions/:id` | delete (author or ADMIN). 409 `RESOURCE_IN_USE` if any paper uses it                                                                                    |

Question body:

```json
{
  "courseCode": "CS816",
  "coCode": "CO2",
  "text": "Compare blue-green and canary deployments.",
  "maxMarks": 5,
  "bloomLevel": "L4",
  "difficulty": "MEDIUM",
  "modelAnswer": "Blue-green switches all traffic at once; canary shifts it gradually...",
  "rubric": [
    { "criterion": "Explains blue-green", "marks": 2 },
    { "criterion": "Explains canary and when to prefer it", "marks": 3 }
  ]
}
```

Rules: codes are upper-cased (`CS816`, `CO1`…`CO99`); marks are positive multiples of 0.5 (≤ 100);
`bloomLevel` `L1`…`L6`; `difficulty` `EASY|MEDIUM|HARD`; a non-empty rubric must add up to
`maxMarks`; `modelAnswer` and `rubric` are optional.

## Papers

| Method & path                      | Who                           | Purpose                                                                                                                   |
| ---------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `GET /papers`                      | staff                         | list; query `page`, `pageSize`, `status`, `courseCode`, `mine=true`, `awaitingMyReview=true` (submitted papers by others) |
| `POST /papers`                     | staff                         | create a DRAFT: `{ title, courseCode, instructions?, durationMinutes? }`                                                  |
| `GET /papers/:id`                  | staff                         | detail with ordered `questions` (snapshot if approved) and `events`                                                       |
| `PATCH /papers/:id`                | author/ADMIN, editable states | `{ title?, instructions?, durationMinutes? }` (the course is fixed)                                                       |
| `PUT /papers/:id/questions`        | author/ADMIN, editable states | `{ questionIds: [...] }`: the complete ordered list; same course only                                                     |
| `DELETE /papers/:id`               | author/ADMIN                  | only drafts that were never submitted                                                                                     |
| `POST /papers/:id/submit`          | author/ADMIN                  | DRAFT or CHANGES_REQUESTED → SUBMITTED (needs ≥ 1 question)                                                               |
| `POST /papers/:id/approve`         | moderator                     | SUBMITTED → APPROVED; freezes the snapshot. `{ comment? }`                                                                |
| `POST /papers/:id/request-changes` | moderator                     | SUBMITTED → CHANGES_REQUESTED. `{ comment }` required                                                                     |
| `POST /papers/:id/reject`          | moderator                     | SUBMITTED → REJECTED. `{ comment }` required                                                                              |
| `GET /papers/:id/snapshot`         | staff                         | the frozen `PaperSnapshot`; 409 `PAPER_NOT_APPROVED` otherwise                                                            |

_Moderator_ = an ADMIN or FACULTY member who is **not** the paper's author (four-eyes). Trying
to moderate your own paper answers 403. An action not allowed in the current state answers 409
`INVALID_STATE_TRANSITION` with `details: { status, allowedFrom }`.

## Error codes used

`UNAUTHENTICATED`, `INVALID_TOKEN`, `TOKEN_EXPIRED` (401) · `FORBIDDEN` (403) · `NOT_FOUND` (404,
also for malformed ids) · `VALIDATION_ERROR` (400, with per-field `details`) ·
`INVALID_STATE_TRANSITION`, `RESOURCE_IN_USE`, `PAPER_NOT_APPROVED` (409) ·
`SERVICE_NOT_READY`, `AUTH_UNAVAILABLE` (503).
