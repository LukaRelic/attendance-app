# Spec Delta

## Purpose

Keeps the staging server's system and images up to date and brings the services back after a reboot.

## ADDED Requirements

### Requirement: Automatic security updates
The server SHALL install security updates automatically every day and SHALL reboot at 04:00 server time (Europe/Vienna) when an update needs it.

#### Scenario: Kernel update
- **WHEN** a security update needs a reboot
- **THEN** the server installs it and reboots at the next 04:00

### Requirement: Services come back after a reboot
The long-running services SHALL restart on their own after a reboot or crash, and missed timer runs SHALL run after the reboot.

#### Scenario: Reboot
- **WHEN** the server reboots during the night
- **THEN** PostgreSQL, the app and Caddy run again without anyone logging in, and `/healthz` answers `ok`

### Requirement: Images rebuilt on every deploy
`./deploy` SHALL rebuild the app and backup images without the build cache, so the operating-system packages inside them are current.

#### Scenario: Deploy
- **WHEN** the owner deploys a commit whose Dockerfiles didn't change
- **THEN** both images are built again from their pinned base images with freshly installed packages
