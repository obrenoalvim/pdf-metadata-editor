# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed

- Commas can be typed in the keywords field, so adding more than one keyword works.
- A PDF that fails to open no longer replaces the one already loaded, and opening a file no longer says it was updated.
- The file picker works from the keyboard, and the same file can be picked twice in a row.
- The page is readable before JavaScript loads.

### Security

- Next.js updated from 16.3.5 to 16.5.3, which closes published security flaws.
