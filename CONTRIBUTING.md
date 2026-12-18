# Contributing

- **Original work only**, written by you or by your AI assistant: no code from other projects, also not converted.
  Facts from specifications in your own words, the specification named as a reference.
- **The wire format is a promise.** A change to how a field is packed changes every device that uses it. Such a
  change needs a new field type or an option that is off by default, never a change to an existing one.
- **JavaScript and C change together.** The C test checks one against the other; keep it passing.
- **Say what was tested and on what** (Node version, compiler, target if you built for a microcontroller).
- Every source file starts with an SPDX licence identifier.
