# Security Policy

## Supported versions

Only the latest published version is maintained (the `main` branch and the latest `vX.Y.Z` tag). Security fixes are not backported to earlier versions: please upgrade to the latest one.

| Version | Supported |
|---|---|
| Latest published | Yes |
| Earlier versions | No |

## How to report a vulnerability

**Do not open a public issue** for vulnerabilities. Use GitHub's private security advisories:

1. Go to the **Security** tab of the repository.
2. Click **Report a vulnerability** (GitHub Security Advisories).
3. Describe the problem, the steps to reproduce it, the affected version and its impact.

We will try to acknowledge receipt within a few days, keep you informed, and publish an advisory and a release with the fix when it is ready. If you wish, we will credit you for the finding in the advisory.

## Scope and considerations

- Vigiarr is designed for a trusted home network. Mounting `/var/run/docker.sock` and `/` is equivalent to root access to the host: this is a design decision documented in the README, not a vulnerability in itself.
- Relevant issues include: authentication or two-factor bypass, privilege escalation from a family member to an administrator, leaks of stored keys, injection, SSRF, CSRF, XSS, and execution of commands beyond what is intended.
