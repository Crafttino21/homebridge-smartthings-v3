# Changelog

All notable changes to this Homebridge plugin will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.1] - 2026-03-13

### Added
- Optional `welcomeBanner` config switch in UI schema (default: `true`).
- Startup banner output with developer name, plugin version, and loaded device count.

### Changed
- Translated README to English.
- Translated plugin logs and internal error messages to English.

## [1.0.0] - 2026-03-13

### Added
- Initial release of `homebridge-smartthings-v3`.
- SmartThings PAT-based platform integration.
- Device discovery, status polling, and command support.
- Core accessory support for switch, outlet, light, lock, contact, motion, temperature, humidity, and water sensors.
