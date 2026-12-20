# Requirements

The owner's requirements for the attendance application. Plans decide how to meet them, one stage at a time. Agents propose changes to this document instead of making them.

## Goal

A residential facility for students in Austria records attendance on paper. Every day at 8 p.m., educators go through the lists to see who is there. The application replaces the paper and makes this faster, more systematic and more reliable.

## Roles

### Educators

- Log in securely.
- See all residents, their rooms, and who belongs to each room.
- Go through the rooms in order and mark each resident present or absent.
- See which rooms are checked and which residents are not.
- Correct entries when necessary.
- See attendance history, as far as their permissions allow.

### Residents

- Log in securely.
- Record that they have left the building and that they have returned.
- See their own current status, and their own history where appropriate.
- Never see or change anything about another resident.

### Administrators

- Manage residents, educators, accounts, rooms, room assignments, permissions and settings.

## Attendance states

Always distinguish present, absent, outside and not yet checked. Also always show where a status comes from: verified by an educator, or reported by the resident. A resident's own report never counts as verified presence. Avoid ambiguous states.

## Use

- The 8 p.m. check needs as few taps as possible, and works well on a phone and a tablet.
- The application is simple, responsive, accessible and fast to navigate.

## Security

- Passwords hashed with Argon2id, or a suitably configured alternative.
- HTTPS for all production traffic, and sensitive data encrypted in transit and at rest.
- Secure sessions, including protection against session fixation.
- Role-based access, checked on the server for every protected operation. Hidden buttons and checks in the browser are not security.
- Validated input, encoded output and parameterized database queries.
- Protection against XSS, CSRF and other common web vulnerabilities.
- Rate limits on authentication, and a secure way to reset passwords.
- Audit logs for sensitive actions, including access to sensitive information.
- Secrets only in environment variables or a secret manager.

## Privacy

The GDPR applies. Design for it from the start:

- Collect as little as possible, and only for a stated purpose.
- Configurable retention periods, secure deletion and deactivated accounts.
- Least privilege, with privacy-friendly defaults.
- Export of a person's data, to answer access requests.
- Hosting in the EU or EEA, with a data-processing agreement.

Technical measures alone don't make the application compliant. Every plan lists what the institution's management or data protection officer must decide or approve.

## Tests

- Unit, integration, database, input validation and security tests.
- End-to-end tests of the educators' and residents' main tasks.
- Residents can't reach other residents' records, and educators can't do administrators' work.
- Two people recording attendance at the same time, and checks that are incomplete or wrong.

## Operation

- EU or EEA hosting, HTTPS, secret management, database migrations, secure backups, recovery, monitoring and logging.
- Only a staging environment with invented data at first. Production and real data need the owner's explicit permission.

## Stages

Each stage is a plan of its own. The owner approves it, tries the result and then starts the next.

1. Foundation: project setup, database, accounts, login, roles and audit log.
2. Rooms, residents and the 8 p.m. check for educators.
3. The residents' area, with leaving and returning.
4. Administration, history, retention, export and deletion.
5. Staging environment, backups, monitoring and recovery.

## Open questions

The owner has not settled these. Ask about those that matter for the stage being planned.

- How do residents and educators get an account, and who resets a forgotten password?
- How many residents, rooms and educators are there?
- What happens when a resident is missing at 8 p.m.? Is anyone notified?
- Are there excused absences, such as weekends at home?
- May every educator see the full history, and how long is it kept?
- How are corrections recorded, and until when are they possible?
- Does the 8 p.m. check have to work without an internet connection?
- Which languages does the interface need?
- Who may host it, and what may that cost?
