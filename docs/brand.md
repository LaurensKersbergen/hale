# Olna brand guide

**Olna is the product name. This is a name change only.** Keep Hale in historical release notes and technical identifiers. The company name, domains and GitHub addresses below are targets. They don’t establish ownership, legal clearance or a live service.

## One name for the product

Use the same name on the phone, on the web and when talking to care teams or developers.

- **Product:** Write **Olna**. Change the name beneath the app icon, in navigation and in conversation. The app icon is the [four-colour clover](olna-app-icons/README.md).
- **Company:** Use **Olna Health** for the organisation behind Olna. Legal notices and store listings must identify the verified operator.
- **Website:** We want `olna.health` as the primary address, `olnahealth.com` as a redirect and `olna.nl` for Dutch visitors.
- **GitHub:** We want `@olnahealth` for the organisation and `olnahealth/olna` for the repository. Until the move, use [the current repository](https://github.com/LaurensKersbergen/hale) for links and installation commands.

## What we want people to remember

**Olna is your lifelong health memory.**

We want everyone to have more years of good health. Olna should help you understand what’s changing, try something that fits your life and see whether it helps.

Keep the promise consistent and choose the example for the person reading it.

- **For individuals:** “On days I walk at lunch, do I feel better in the afternoon?” Start with what someone wants to feel or do. A wearable can help, but owning one should never define the audience.
- **For families and care teams:** “I’m going home a day early. Has the nurse confirmed Thursday too?” Show what’s agreed, what’s still open and who will follow up.
- **For developers:** “Can two assistants reproduce the same comparison from the same readings?” Explain the personal health context engine, data provenance and permissions precisely. Name technical concepts when they clarify how Olna works.

These questions describe our ambition. Check the [current release](../README.md) before writing feature claims. Today’s archive runs on a server the person chooses. Approved assistants have ongoing read access. Don’t promise on-device storage, one-answer permissions, care coordination or longer life as a proven result.

## How Olna sounds and looks

Write like someone who has time to listen. Lead with an ordinary moment, use words people recognise and show the evidence behind a conclusion. “You slept longer on the nights before your walks” leaves room for uncertainty. “Walking gave you more energy” claims a cause we haven’t established.

The app icon, the favicon and the mark inside the app are the [four-colour clover](olna-app-icons/README.md): one lobe for each pillar Olna covers today (sleep, cardio, strength and recovery). Keep the rest of Hale’s visual identity. The colours, typography, spacing, layout, motion and light and dark themes stay the same. Where the name appears alongside the mark, replace only the text and preserve its styling. The Basie kit is an earlier exploration.

## How we release the rename

Work in separate, reviewable changes. An agent can prepare the next step without assuming permission to publish it.

1. **Confirm the name:** Check for confusion with Olna.ai and Ona Health, verify Dutch and EU name clearance and recheck the domains and GitHub handle. Get the owner’s approval before registering, buying or publishing anything.
2. **Change the visible name:** Update the README, vision, strategy, web screens, page titles, iOS display name and permission prompts in `ios/project.yml`, connection screens, briefings, CLI help and release materials. Check privacy notices, terms and store copy against the actual operator. Use “Olna (formerly Hale)” once in the transition release notes.
3. **Check visual continuity:** Compare the same screens before and after the rename in both themes and on the iPhone home screen. Update screenshots and previews only where the old name is visible. Apart from the app icon, keep the existing artwork and design tokens untouched.
4. **Verify an upgrade:** Run `npm test` and test an upgrade with a fictional Hale archive. Confirm the same history opens, old pairing links work, existing connections still sync and exports still import. Check a clean install too. Review remaining Hale references individually, including generated assets and test expectations.

GitHub, deployment links, domains and provider callbacks are outside this rename. Any future move requires separate approval.

**Keep compatibility by default.** Leave `node hale`, the package name, `HALE_*` settings, `hale.db`, archive formats, `hale://pair`, `dev.hale.app`, background task IDs and existing MCP tool names intact. If any must change, ship migration and rollback instructions with tests for both old and new installations. A name change should never make someone start their health history over.

## Release checks for the rename

Block the release if any check fails. Record the builds, devices and results in the pull request. Use fictional records throughout.

- **Before editing:** Run `npm test` on the current release. Keep a copy of that build and a separate test archive with two accounts, distinct readings and a paired test phone. Record the counts, latest sync and daily briefing for each account.
- **Before merging:** Run `node --test test/rebrand.test.js`, then `npm test`. Keep the original compatibility expectations. Require the server, MCP client, Docker, iPhone sync and Xcode builds in CI to pass. The iOS and web checks in the rebrand test inspect source files. They cannot verify an installed upgrade.
- **Before shipping:** Install the new iPhone build over the old one with the same signing team and bundle ID. Keep the Keychain service, sync progress keys and `X-Hale-Sync-*` headers. Check existing pairing, background sync, a fresh QR pairing and a repeated sync without duplicate readings. Compare both accounts with the original counts and briefings. Test an existing web profile on the same origin and a clean browser.
- **Before changing domains:** Treat this as a separate release. A redirect alone won’t move browser storage, cookies or a paired phone to a new origin. Test the old server address, provider callbacks and existing MCP connections alongside the new setup. Keep the old address working until each client has a verified migration path.
- **If an upgrade fails:** Stop the rollout. Rehearse switching back to the previous build using a copy of the upgraded test archive. Verify readings added after the upgrade are still present. Never overwrite a live archive with an older snapshot to undo a branding change.
