# localization Specification

## Purpose

Keeps every piece of interface text in German and in one translation file, so wording can be reviewed and changed in one place and another language can be added later without touching code.

## Requirements

### Requirement: German interface
All text shown to users, including pages, form labels, validation messages, error pages and the messages of the first-administrator command, SHALL be in German. Pages SHALL declare `lang="de"`.

#### Scenario: Login page
- **WHEN** the login page is requested
- **THEN** its HTML element has `lang="de"` and its labels and buttons are German

### Requirement: Text in a translation file
Interface text SHALL come from a translation file by key, not from text written into code or templates. Using a key that is missing from the file SHALL fail.

#### Scenario: Missing key
- **WHEN** a page uses a translation key that does not exist in the file
- **THEN** rendering fails with an error naming the key, and an automated test catches it

#### Scenario: Unused keys
- **WHEN** the automated checks run
- **THEN** they fail if the translation file contains a key that no code or template uses
