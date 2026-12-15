# Hale’s vision

**Hale is your lifelong health memory. It brings together everything that has happened to your health and makes it available to the AI applications you choose.**

When I change doctors, I want to take the lab results from my GP, the instructions I got at the hospital and my own notes about recovery with me. When I change watches or assistants, I want to keep the years of readings that tell me what’s normal for me. Keeping that history shouldn’t mean giving every new app a copy of it.

[Hale 3.0](../README.md) starts with a personal archive of health and fitness readings on a server you choose. It can give an AI assistant read access to that archive. The care coordination and narrower permissions below are what we want to build next. They aren’t available today.

## The first question we want to answer

> I’m coming home from hospital a day early. Is someone coming to help me on Thursday?

We want to start in the Netherlands with people who already receive home care (*thuiszorg*) and need it to resume after a hospital stay. [Amsterdam UMC’s orthopaedics department](https://www.amsterdamumc.nl/nl/patienteninformatie/informatie-over-ontslag-uit-het-ziekenhuis) asks patients to agree on a restart date with their home care provider. A [transfer nurse can also make the request](https://www.amsterdamumc.nl/nl/patienteninformatie/bureau-nazorg-zorg-na-ontslag-uit-het-ziekenhuis). If the date changes, who checks that the new plan works?

Imagine I’m the patient. I expect to go home on Friday. My daughter agrees to pick me up, the district nurse confirms the first visit and I arrange for a wheelchair to arrive that morning. On Wednesday the hospital moves my discharge to Thursday. My daughter confirms the new pickup time. I ask Hale what still needs arranging.

> Your daughter has confirmed she can pick you up on Thursday. The home care team confirmed Friday’s visit. They haven’t confirmed Thursday yet. Your wheelchair is still due on Friday.

I can see who agreed to each arrangement, when they confirmed it and what they agreed to do. The transfer nurse (*transferverpleegkundige*) has agreed to call the home care team if there’s no reply by noon. When the district nurse (*wijkverpleegkundige*) confirms Thursday, I can see when to expect the visit. The wheelchair still needs attention.

The nurses should be able to confirm the change in the software they already use. I shouldn’t have to import my entire medical file, connect an AI assistant or ask my daughter to coordinate my care.

At my next appointment, I want to be able to answer a different question: “When did home care actually restart?” I can check the nurse’s record of the first visit alongside my own notes about those first days at home. I don’t have to piece it together from messages about when the visit was supposed to happen.

## What Hale needs to remember

My watch records what happened. A care plan also records what somebody has agreed to do. Both can change, and I need to know which version I’m looking at.

For a reading, keep the source, date, unit and method. If I switch watches and the new watch measures heart rate variability differently, show me where the comparison stops making sense. If a late sync changes a result, show me why.

For a care arrangement, keep the source, the agreed date, who accepted it and who will follow up by when. A request, an accepted visit and a visit that actually took place are three different things. When the plan changes, flag only the arrangements that depend on the change. Friday’s confirmation still means Friday.

An assistant can point out a conflict and draft a question. A person decides whether to send it. Only the responsible person or team can accept the work or confirm it happened. If a source is out of date or nobody replies, say so and show the agreed way to reach a person. Hale never decides whether it’s safe to go home.

## Who gets to see what

I choose whether to involve my daughter as a *mantelzorger*. She can decline. If she helps with the ride, she sees where and when to pick me up, without seeing my diagnosis. The home care team needs the agreed start time and relevant care instructions. The hospital and home care provider keep their own clinical records. Even the fact that I’m expecting a visit is private.

My copy of the history should stay encrypted on my device. Before Hale sends anything to an AI app, I should see which facts it needs and approve them for that question. Asking about my ride shouldn’t send the discharge letter. Access ends with the answer or when I close the conversation, whichever comes first. My daughter’s permission to help with the ride is a separate decision with its own end date.

I should be able to see what I shared, with whom and when, and stop future access. An app may already have a copy. Tell me what it keeps and how to ask for deletion before I share.

The [privacy and handover checks](launch/checklist.md#before-we-use-real-care-data) have to pass before we use real care data. The [security page](security.md) explains why the current server doesn’t meet that standard.

## Independence includes Hale

Your health history should outlive every device, app and AI model you use. If I leave Hale, I should be able to take my history, corrections and personal rules with me. Another tool should be able to use that export to reproduce a calculation or distinguish an old plan from the latest agreement. A new app needs its own permission. It doesn’t inherit the old app’s access.

The same rules should apply to software we build, a chart I make for myself and an app someone else builds. A running app should be able to ask Hale for my average sleep after late runs without connecting to every watch I’ve owned. My device can calculate that number without sending my exact bedtimes or any information about my care. Changing what I count as a late run should change the answer without rewriting a workout.

## How we’ll know it helps

Start with a fictional discharge and walk through the change of date with patients, relatives, transfer nurses and home care planners. Compare their usual tools and a simple checklist with the same process using Hale. Can everyone tell which visit is confirmed, who will make the next call and what the patient will see if nobody answers?

The outcome we care about is whether the first visit happens when agreed, with fewer calls to chase it and less work for the family. If a checklist works just as well, or the real problem is that no nurse is available, we should rethink where Hale can help.
