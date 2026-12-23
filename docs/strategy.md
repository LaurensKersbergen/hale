# Our product strategy

**We want everyone to have more years of good health.** What would better health feel like for you tomorrow? Maybe you’d wake up rested or have enough energy after work to play with your kids.

We’re building Olna to be [your lifelong health memory](vision.md). Our core technology is a **personal health context engine**. It connects what you’re experiencing today with what you’ve tried before, what you could keep up and how you felt afterwards.

## Five questions Olna should answer

Whether I’m trying to sleep better or getting back on my feet after surgery, I want to know the same five things.

- **Memory:** What happened?
- **Understanding:** What does it mean for me?
- **Action:** What could I do about it?
- **Coordination:** Who will see this through?
- **Learning:** Did it actually help?

## Six ways to use Olna

These are the moments we’re designing for.

1. **Understand your health over time:** Has my resting heart rate changed since last year, or does my new watch measure it differently?
2. **Improve your everyday health:** I want more energy in the afternoon. What could I try this week, and how will I know if it helps?
3. **Get ready for a visit:** What’s changed since I last saw my GP, and what do I still need to ask?
4. **Keep care on track:** I’m coming home from hospital a day early. Has the nurse agreed to come a day early too?
5. **Let someone help:** Can my daughter arrange my rides for six weeks without seeing my diagnosis?
6. **Share just enough:** Can my sleep app see how long I usually sleep without getting my exact bedtimes?

## How the personal health context engine works

I feel more energetic on days I walk at lunch. Is the walk making a difference?

My watch shows when I walked. My notes tell me how I felt that afternoon. My sleep records add a detail I missed. On most days I went for a walk, I’d also slept longer the night before.

Now I have a better question. On days when I’ve had about the same amount of sleep, do I still feel better after a walk?

To make that comparison trustworthy, we’re designing the context engine around six functions.

1. **Data provenance:** Keep the source, timestamp and measurement method for each observation so I can trace an answer back to the original records.
2. **Reconciliation:** Deduplicate workouts, convert compatible units and flag readings that different devices measure in ways we can’t compare.
3. **Longitudinal modelling:** Link what I planned to do, what I actually did and how I felt afterwards as distinct events over time.
4. **Personal baselines:** Compare each change with what’s normal for me. Flag other factors, like sleep, that might explain the difference.
5. **Permissioned retrieval:** Find the evidence relevant to my question. Let me inspect the days behind the comparison and share just the result with an app.
6. **Outcome tracking:** Revisit the comparison as I add observations or correct a record. Show whether the pattern holds and where the evidence is too thin to tell. A pattern alone can’t establish causality.

## Where Olna sits in the AI stack

**Olna provides the health context an agent uses. The agent harness runs the task.** Here’s how the work splits when I ask about my lunchtime walks.

1. **Data sources:** My watch records sleep and activity. I record how I feel.
2. **Olna:** The context engine should select comparable days, calculate the difference and enforce what I’ve agreed to share.
3. **Agent harness:** The harness manages the conversation, calls Olna’s tools and returns the results to the model.
4. **AI model:** The model can explain the comparison, point out uncertainty and suggest a follow-up question.

Agent harnesses can already store long-term memory. Our test is whether I can switch assistants and reproduce the same comparison from the same evidence. My history and corrections should travel with me, even if I leave Olna. A new assistant needs fresh permission.

## Where we start

We’ll test two ideas in parallel. Can Olna help people find a change worth sticking with? Can it help families rely on the care they’ve arranged?

### Everyday health and wearables

[Olna today](../README.md) brings Apple Health and Fitbit readings together in a daily briefing on sleep, cardio, strength and recovery. When a new watch measures heart rate variability differently, Olna starts a new baseline. A change in measurement shouldn’t look like a change in health.

We’ll start with people who rarely check their watch data and people who don’t own a tracker. A note about my walk and how I felt afterwards should be enough to get started. A watch should save me some typing.

In each group, we’ll look at how many people try a change, come back to see whether it helped and keep doing it if it did.

### Care coordination in the Netherlands

Some [Amsterdam UMC patients](https://www.amsterdamumc.nl/nl/patienteninformatie/informatie-over-ontslag-uit-het-ziekenhuis) arrange their own return to home care. [ZorgDomein](https://support.zorgdomein.com/hc/nl/articles/36228123981202-Hoe-reageer-ik-op-een-plaatsingsverzoek) already lets providers confirm a placement. We’re interested in what happens after everyone has said yes.

I’m going home on Thursday instead of Friday. My daughter can pick me up on Thursday, but the nurse and the wheelchair are still due on Friday. Who’s following up, and when will I know?

We’ll walk through a fictional discharge with a patient, relative, transfer nurse and planner. If their usual software or a checklist works just as well, or the problem is a shortage of nurses, we’ll look elsewhere.

After passing the [privacy and handover checks](launch/checklist.md#before-we-use-real-care-data), we’ll pilot with one hospital and one home care provider. We’ll expand only if more people receive their first visit on time, staff and families both spend less time chasing arrangements and a provider will pay to continue.

## What we’ll ask of every new feature

**Is it worth your time?** We’ll ask for another measurement only if it could change what you do next.

**Who makes the decision?** Olna can point out a gap and draft a question. Only you and the people caring for you can agree on a plan and confirm what happened.

**What leaves your device?** Today, Olna stores readings on a server you choose. Its Model Context Protocol (MCP) server gives an approved assistant ongoing read access to the areas you allow, until you revoke it, and a log shows which assistant read what and when. Our goal is to support encrypted storage on your device and permission to share a single answer.

## How we grow

One letter from a specialist should be enough to prepare for a visit. One invitation should let a relative help with a ride. Before we take Olna to a second country, we’ll test whether the same approach works for referrals and follow-up tests.

We’ll test three ways to pay for Olna while keeping core care coordination free for patients and families.

- **Individuals:** Will people pay for help finding habits that work for them and sticking with them?
- **Healthcare organisations:** Will home care providers pay for time saved? We’ll approach hospitals and regional networks next, and insurers only with evidence of fewer avoidable visits or admissions.
- **Health apps:** Will developers pay for an API that answers specific questions across years of readings from different devices? We’ll test this only when we can enforce the same permissions outside Olna. We won’t sell personal histories.

## If every AI assistant had perfect memory, why choose Olna?

As the [European Health Data Space](https://health.ec.europa.eu/ehealth-digital-health-and-care/european-health-data-space-regulation-ehds_en) makes records easier to exchange, we’ll need to prove that Olna can do three things better than another app with the same information.

- **Interpret a lifetime of evidence:** Can we reliably distinguish a real change from a new device, a duplicate record or a correction?
- **Learn what helps each person:** Does knowing what someone tried, sustained and experienced help them choose a better next step than their latest readings alone?
- **Follow through across organisations:** Can we work with providers in the software they already use to verify who accepted responsibility and whether care happened?

We’ll build an evaluation benchmark with European care teams using thousands of fictional cases. For every model or product change, we’ll test whether Olna catches missing details, conflicting instructions and tasks nobody has agreed to take on. We’ll also check that each person sees only what they’re allowed to see.

The harder test comes months later. Do people still feel the difference they hoped for? Did the care they counted on arrive?
