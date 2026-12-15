# Hale’s vision

**Your health history should outlive every device, app and AI model you use.**

You should be able to switch watches without losing years of training, ask a different assistant about your sleep tomorrow and try a new running app without spending a month teaching it about you.

We’re building Hale to be the independent infrastructure for personalized health software. For you, that means a lifelong health record you control. For builders and businesses, it means they can build something useful on top of that record without rebuilding the connections to every device.

The [README](../README.md) describes what works today. This is where we want to take it.

## One record, three audiences

Imagine you ask your usual assistant a question.

> On work nights, do I sleep less after a late run?

**A. Use it yourself.** You decide what counts as late and which days you work. Hale brings together your runs and sleep readings. Your assistant shows the two averages, how many nights went into each and which nights were missing. You can check the answer without opening another dashboard.

**B. Build something for yourself.** You want that comparison every Sunday. You ask a coding assistant to turn it into a chart. You change the cutoff from 8 pm to 9 pm and exclude travel days. The chart uses the same history. You can share the rule with a friend without sharing a single reading.

**C. Build for others.** A running app wants to use that comparison to help plan your week. You let it read the two averages and the number of nights behind each for 30 days. It has no reason to see your routes or exact bedtimes. If you leave, the app loses access to new readings. You keep your history, your rule and your chart.

That’s one product serving three audiences. Each step builds on the one before it.

## How it fits together

```text
Watches, phones, wearables and imports
                  ↓
       Your health record
       Sources, dates, units and corrections
       Definitions and personal rules
       Permissions and access history
                  ↓
       Shared calculations and access checks
          ↙             ↓             ↘
    AI assistants    Your tools    Partner apps
```

Keep three things separate. The watch records what happened. Hale documents how it calculated the result. You decide what’s worth comparing.

A corrected workout can change your chart. Editing the chart can never rewrite the workout. If a new watch measures sleep differently, Hale should show where the method changed and which readings still compare.

Our own software should use the same interfaces we give builders. If a builder can’t reproduce a result without reading our server code, we have more work to do.

## Independence includes Hale

| When you change… | What you should keep |
| --- | --- |
| Watch or phone platform | Your history, where each reading came from and what still compares. |
| App or AI assistant | Your rules and results. Each new tool needs its own permission. |
| Hosting provider | A record you can restore and verify on another server. |
| Hale itself | A documented export that an independent tool can use to reproduce your results. |

Revoking access stops future reads. It can’t recall copies an app already received. Show people what was shared and how to ask the app to delete it.

## Why this matters as AI gets better

If making software gets easier, people can afford to replace it more often. A chart you build on Sunday might be a feature in your running app by Friday. Years of health history are much harder to replace.

Our bet is that people will value the freedom to change tools and that teams will pay us to keep the underlying connections reliable. We’ll start in Europe. The reason to choose Hale should be how quickly a team can give someone a correct, useful result and how well it holds up when a device changes or a sync fails.

## What we build first

**Everything Hale offers should work exceptionally well and be remarkably simple to use.** If it needs a walkthrough, simplify it or narrow what we offer.

Start with our own daily use, then invite a few people. Check the same comparison in ChatGPT, Claude and Codex. Include missing nights and a corrected workout. See whether people come back with questions of their own.

Open the interfaces to builders when people want to reuse a calculation. Work with a first partner when a builder can get the right answer from the documentation alone.

The test is simple. Move your weekly review into a new app, verify the result and disconnect the old one. You should never have to start over.
