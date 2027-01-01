# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- A notice appears when the PDF is digitally signed, since the downloaded copy loses the signature's validity.

### Fixed

- Commas can be typed in the keywords field, so adding more than one keyword works.
- A PDF that fails to open no longer replaces the one already loaded, and opening a file no longer says it was updated.
- The file picker works from the keyboard, and the same file can be picked twice in a row.
- The page is readable before JavaScript loads.
- Clearing or editing a field no longer leaves the old value in XMP metadata. XMP is read to fill in missing fields and removed from the downloaded file, so a PDF/A file no longer declares itself as PDF/A.
- Old document information left loose in the file by earlier saves, such as a previous author, is no longer kept in the downloaded file.
- Empty text fields are removed from the file instead of being saved as empty text.
- PDF files that the system reports without a file type are accepted.
- Dropping a file outside the upload box no longer leaves the page.

### Security

- Next.js updated from 16.3.5 to 16.5.3, which closes published security flaws.
