# Security Policy

## Reporting a vulnerability

Please **do not** report security vulnerabilities through public GitHub issues, discussions, or pull requests.

Instead, report vulnerabilities privately through GitHub Security Advisories for this repository ("Security" -> "Report a vulnerability").

Please include as much of the following as you can:

- Description of the vulnerability and its potential impact
- Affected component (for example: workflow auth/ownership, HTTP/A2A/Chat channel verification, sandbox isolation, code-mode continuation signing, or tool approval enforcement)
- Minimal reproduction steps or proof-of-concept
- Suggested remediation, if known

## Response expectations

We aim to acknowledge reports within 3 business days and coordinate a fix and disclosure timeline with the reporter before publishing details.

## Scope

Security issues in `teve` include, but are not limited to:

- Cross-tenant or cross-caller authentication/authorization bypasses in session channels, tool approvals, or dynamic definitions
- Webhook signature verification bypasses
- Code-mode continuation signature forgery or replay vulnerabilities
- Sandbox isolation escapes or credential leaks (for example, leaking sandbox secrets or desktop URLs into logs or workflow state)
- Vulnerabilities in vendored code under `src/vendor/eve/` (please note whether the issue also affects upstream `vercel/eve`)
