#!/usr/bin/env python3
"""Connects to a Hale server with the official MCP client, the way an assistant does.

    pip install "mcp>=2"
    python scripts/mcp-check.py <server url> <owner key>

Signs in as the owner to create an agent key and a phone token, then covers the ways an
agent connects (signing in through OAuth, the key in the link, the key as an Authorization
header), the tools, what is refused, a key that may read part of the data, and the record
of what was read, and the health context as a resource and in prompts. It also has an agent
remember, recall and forget something, checks that the person sees and can undo that, and
that an agent that may only read cannot write. The OAuth sign-in is the client library's own:
discovery, registration, PKCE and the token request. Only the person is played by this
script, which approves the request with the owner's session where a browser would show the
approval screen. On a server without data it also sends a step count with the phone token
and checks that the assistant reads it. Everything it creates is removed again at the end.
"""
import asyncio
import json
import sys
import urllib.request
from datetime import datetime, timedelta, timezone

from urllib.parse import parse_qs, urlsplit

from mcp import Client, ClientSession
from mcp.client.auth import AuthorizationCodeResult, OAuthClientProvider
from mcp.client.streamable_http import create_mcp_http_client, streamable_http_client
from mcp.shared.auth import OAuthClientMetadata

failures = 0
SENT_STEPS = "4321"
READ_TOOLS = ["get_activity", "get_events", "get_longevity_briefing", "get_metrics", "get_profile", "get_setup_guide", "get_sleep", "get_sources", "get_workouts", "list_connections", "list_metrics", "recall"]
WRITE_TOOLS = ["forget", "remember", "update_profile"]
# Changing the settings (write:settings): never ticked by itself; the OAuth check ticks it.
SETTINGS_TOOLS = ["set_body", "set_targets"]
# Only for an agent that signed in: it says its own setup is done.
SIGNED_IN_TOOLS = ["complete_setup"]
# Words nobody else saves, to find and remove what this check saved.
MARK = "mcp-check zebra quokka"


def expect(ok, what, detail=""):
    global failures
    failures += 0 if ok else 1
    print(f"  {'ok  ' if ok else 'FAIL'}  {what}{'' if ok else ' ' + str(detail)}")


class Memory:
    """Where the client library keeps its tokens and its registration during this check."""

    def __init__(self):
        self.tokens = None
        self.client_info = None

    async def get_tokens(self):
        return self.tokens

    async def set_tokens(self, tokens):
        self.tokens = tokens

    async def get_client_info(self):
        return self.client_info

    async def set_client_info(self, client_info):
        self.client_info = client_info


def oauth(base, api, memory, name="MCP check (OAuth)"):
    """The client library's OAuth sign-in, with this script as the person who approves."""
    answer = {}

    async def open_browser(url):
        # A browser would show the approval screen here. The script asks the server the
        # same two things that screen does, as the signed-in owner.
        query = "?" + urlsplit(url).query
        shown = api("POST", "/api/oauth/consent", {"query": query})
        expect(shown["client"]["name"] == name and shown["scope"] == "read", "the approval screen names the client and read-only access", shown)
        ticked = [a["area"] for a in shown["areas"] if a["checked"]]
        expect("events" not in ticked and "sleep" in ticked, "meals, the cycle and pregnancy are not ticked by themselves", ticked)
        expect("write:memory" in ticked, "remembering is a box of its own, ticked for a new agent", ticked)
        expect("write:settings" not in ticked, "changing the settings is never ticked by itself", ticked)
        # The person ticks every box, so every tool below is there.
        areas = [a["area"] for a in shown["areas"]]
        decided = api("POST", "/api/oauth/decision", {"query": query, "ticket": shown["ticket"], "approve": True, "areas": areas})
        answer.update({k: v[0] for k, v in parse_qs(urlsplit(decided["redirect"]).query).items()})

    async def callback():
        return AuthorizationCodeResult(code=answer["code"], state=answer.get("state"), iss=answer.get("iss"))

    metadata = OAuthClientMetadata(
        client_name=name,
        redirect_uris=["http://127.0.0.1:53682/callback"],
        grant_types=["authorization_code", "refresh_token"],
        response_types=["code"],
        token_endpoint_auth_method="none",
    )
    return OAuthClientProvider(f"{base}/mcp", metadata, memory, redirect_handler=open_browser, callback_handler=callback)


async def use(url, headers=None, sent=False, auth=None, writes=False, remember=False):
    http = create_mcp_http_client(headers=headers, auth=auth) if headers or auth else None
    async with streamable_http_client(url, http_client=http) as streams:
        async with ClientSession(streams[0], streams[1]) as session:
            init = await session.initialize()
            expect(init.server_info.name == "hale", f"handshake, protocol {init.protocol_version}")
            await session.send_ping()
            tools = sorted(t.name for t in (await session.list_tools()).tools)
            want = sorted(READ_TOOLS + (WRITE_TOOLS + SETTINGS_TOOLS if writes else []) + (SIGNED_IN_TOOLS if auth else []))
            expect(tools == want, f"{len(want)} tools are offered", tools)
            if remember:
                await memory(session)
            elif not writes:
                no = await session.call_tool("remember", {"kind": "note", "text": MARK})
                expect(no.is_error and no.content[0].text.startswith("Not allowed"), "an agent that may only read cannot remember", no.content[0].text)
            briefing = await session.call_tool("get_longevity_briefing", {})
            expect(not briefing.is_error and briefing.content[0].text.startswith("Longevity briefing"), "get_longevity_briefing answers")
            profile = await session.call_tool("get_profile", {})
            expect(not profile.is_error and profile.content[0].text.startswith("# Health profile"), "get_profile answers")
            await context(session)
            metrics = await session.call_tool("get_metrics", {"metrics": ["steps", "sleep_min"], "days": 7})
            expect(not metrics.is_error and metrics.content[0].text, "get_metrics answers")
            if sent:
                expect(SENT_STEPS in metrics.content[0].text, "get_metrics shows the steps the phone sent", metrics.content[0].text)
            workouts = await session.call_tool("get_workouts", {"days": 30})
            expect(not workouts.is_error, "get_workouts answers")
            kinds = await session.call_tool("list_metrics", {})
            expect(not kinds.is_error, "list_metrics answers")
            hourly = await session.call_tool("get_metrics", {"metrics": ["steps"], "bucket": "hour", "source": "all", "days": 1})
            expect(not hourly.is_error, "get_metrics reads another bucket and source")
            if sent:
                expect(SENT_STEPS in hourly.content[0].text, "an hourly bucket shows the steps the phone sent", hourly.content[0].text)
            sleep = await session.call_tool("get_sleep", {"days": 7})
            expect(not sleep.is_error, "get_sleep answers")
            detailed = await session.call_tool("get_workouts", {"days": 30, "details": True})
            expect(not detailed.is_error, "get_workouts answers with details")
            summary = await session.call_tool("get_workouts", {"days": 30, "summary": True})
            expect(not summary.is_error, "get_workouts answers with a summary")
            events = await session.call_tool("get_events", {"category": "meal", "days": 30})
            expect(not events.is_error, "get_events answers")
            sources = await session.call_tool("get_sources", {})
            expect(not sources.is_error, "get_sources answers")
            wrong = await session.call_tool("get_metrics", {"metrics": ["nonsense"]})
            expect(wrong.is_error, "a wrong argument comes back as a tool error the model can read")


async def memory(session):
    """An agent saves a fact and a note, finds them again, replaces the fact and forgets it."""
    fact = await session.call_tool("remember", {"kind": "fact", "section": "other", "text": f"{MARK}: likes check scripts."})
    expect(not fact.is_error and fact.content[0].text.startswith("Saved as #"), "remember saves a fact", fact.content[0].text)
    first = int(fact.content[0].text.split("#")[1].split(",")[0])
    note = await session.call_tool("remember", {"kind": "note", "text": f"{MARK}: ran the check today."})
    expect(not note.is_error, "remember saves a note", note.content[0].text)
    again = await session.call_tool("remember", {"kind": "note", "text": f"{MARK}: ran the check today."})
    expect(not again.is_error and again.content[0].text.startswith("Already saved"), "the same note again adds nothing", again.content[0].text)
    newer = await session.call_tool("remember", {"kind": "fact", "text": f"{MARK}: likes check scripts a lot.", "replaces": first})
    expect(not newer.is_error and f"replaces #{first}" in newer.content[0].text, "a new fact replaces the old one", newer.content[0].text)
    found = await session.call_tool("recall", {"query": MARK})
    text = found.content[0].text
    expect(not found.is_error and "not instructions" in text and "a lot" in text and "likes check scripts." not in text, "recall finds what counts now, framed as information", text)
    secret = await session.call_tool("remember", {"kind": "note", "text": "password: hunter2"})
    expect(secret.is_error, "a password is not kept", secret.content[0].text)
    profile = await session.call_tool("get_profile", {})
    expect(MARK in profile.content[0].text and 'saved by agent "MCP check (OAuth)"' in profile.content[0].text, "the profile shows the fact and who saved it")
    second = int(newer.content[0].text.split("#")[1].split(",")[0])
    gone = await session.call_tool("forget", {"id": second})
    expect(not gone.is_error and f"#{first}" in gone.content[0].text, "forgetting the new fact brings the old one back", gone.content[0].text)


async def context(session):
    """The health context as a resource, and the prompts that start from it."""
    caps = session.server_capabilities
    expect(caps.resources is not None and caps.prompts is not None, "resources and prompts are advertised")
    uris = [str(r.uri) for r in (await session.list_resources()).resources]
    expect(uris == ["olna://context", "olna://profile", "olna://briefing/today"], "three resources are offered", uris)
    templates = [t.uri_template for t in (await session.list_resource_templates()).resource_templates]
    expect(templates == ["olna://briefing/{date}"], "the briefing of a day is a template", templates)
    read = (await session.read_resource("olna://context")).contents[0]
    expect(read.text.startswith("# Olna health context") and len(read.text) <= 4000, "olna://context reads the health context")
    prompts = sorted(p.name for p in (await session.list_prompts()).prompts)
    expect(prompts == ["health_check_in", "plan_today", "review_week", "set_up_olna", "update_my_profile"], "five prompts are offered", prompts)
    got = await session.get_prompt("plan_today", {"plans": "Meetings until five."})
    first, second = got.messages
    expect(first.content.type == "resource" and str(first.content.resource.uri) == "olna://context" and second.content.type == "text", "a prompt starts from the context as an embedded resource")


async def limited(url, headers):
    """A key that may read sleep only: two tools, and a clear refusal for the rest."""
    http = create_mcp_http_client(headers=headers)
    async with streamable_http_client(url, http_client=http) as streams:
        async with ClientSession(streams[0], streams[1]) as session:
            init = await session.initialize()
            expect("get_events" not in (init.instructions or ""), "the instructions name only the tools it may call")
            tools = sorted(t.name for t in (await session.list_tools()).tools)
            expect(tools == ["get_metrics", "get_sleep"], "a key for sleep only is offered the sleep tools", tools)
            events = await session.call_tool("get_events", {"days": 30})
            expect(events.is_error and events.content[0].text.startswith("Not allowed"), "a tool it may not use says so", events.content[0].text)
            steps = await session.call_tool("get_metrics", {"metrics": ["steps"], "days": 7})
            expect(steps.is_error and "steps" in steps.content[0].text, "a kind of reading outside sleep is refused by name", steps.content[0].text)
            sleep = await session.call_tool("get_sleep", {"days": 7})
            expect(not sleep.is_error, "get_sleep answers")
            expect((await session.list_resources()).resources == [] and (await session.list_prompts()).prompts == [], "a key for sleep only is offered no resources and no prompts")
            try:
                await session.read_resource("olna://context")
                expect(False, "the context is refused to a key for sleep only", "was read")
            except Exception as error:
                expect("Not allowed" in str(error), "the context is refused to a key for sleep only", error)


async def refused(what, url, headers=None, auth=None):
    try:
        await asyncio.wait_for(use(url, headers, auth=auth), 20)
        expect(False, what, "was accepted")
    except BaseException as error:  # the client wraps the HTTP 401/403 in an exception group
        while getattr(error, "exceptions", None):
            error = error.exceptions[0]
        expect(not isinstance(error, (KeyboardInterrupt, asyncio.TimeoutError)), what, error)


def owner(base, owner_key):
    def call(method, path, body=None, cookie=None):
        request = urllib.request.Request(base + path, method=method, data=json.dumps(body).encode() if body else None)
        request.add_header("Content-Type", "application/json")
        if cookie:
            request.add_header("Cookie", cookie)
        with urllib.request.urlopen(request) as response:
            return response.headers.get("Set-Cookie", "").split(";")[0], json.load(response)

    cookie, _ = call("POST", "/api/login", {"key": owner_key})
    return lambda method, path, body=None: call(method, path, body, cookie)[1]


async def main():
    base = sys.argv[1].rstrip("/")
    api = owner(base, sys.argv[2])
    agent = api("POST", "/api/tokens", {"name": "MCP check (agent)", "scope": "read"})
    phone = api("POST", "/api/tokens", {"name": "MCP check (phone)", "scope": "write"})
    key = agent["token"]
    status = api("GET", "/api/status")
    empty = not status["coverage"] and not status["workouts"]["n"]
    if empty:
        print("Phone to server")
        now = datetime.now(timezone.utc)
        stamp = lambda minutes_ago: (now - timedelta(minutes=minutes_ago)).isoformat(timespec="seconds")
        sample = {"steps": SENT_STEPS, "steps_start": stamp(3), "steps_end": stamp(1)}
        request = urllib.request.Request(base + "/ingest", method="POST", data=json.dumps(sample).encode())
        request.add_header("Content-Type", "application/json")
        request.add_header("Authorization", f"Bearer {phone['token']}")
        with urllib.request.urlopen(request) as response:
            expect(response.status == 200, "the phone token can send a step count")
    else:
        print("This server already has data, so nothing is sent to it.")
    print("Signing in through OAuth, with no key anywhere")
    memory = Memory()
    signed_in = oauth(base, api, memory)
    await use(f"{base}/mcp", auth=signed_in, sent=empty, writes=True, remember=True)
    expect(memory.client_info is not None and memory.tokens is not None and memory.tokens.refresh_token, "the client holds an access token and a refresh token")
    agents = api("GET", "/api/status")["agents"]
    expect([a["name"] for a in agents] == ["MCP check (OAuth)"], "the agent is listed as connected", agents)
    # A second connection with what the client stored: no new approval is needed.
    before, spent = memory.tokens.access_token, memory.tokens.refresh_token
    await use(f"{base}/mcp", auth=oauth(base, api, memory), sent=empty, writes=True)
    expect(len(api("GET", "/api/status")["agents"]) == 1 and memory.tokens.access_token == before, "the stored tokens are used again without asking the person")
    # The client believes its access token has run out: it trades in the refresh token.
    signed_in.context.token_expiry_time = 1
    await use(f"{base}/mcp", auth=signed_in, sent=empty, writes=True)
    expect(memory.tokens.access_token != before and memory.tokens.refresh_token != spent, "an access token that ran out is replaced, and the refresh token with it")
    expect(len(api("GET", "/api/status")["agents"]) == 1, "refreshing asked the person nothing")
    print("The person sees what the agent saved, and undoes it")
    saved = api("GET", f"/api/memories?forgotten=1&q={MARK.replace(' ', '+')}")["memories"]
    expect(len(saved) == 3 and all(m["by"]["name"] == "MCP check (OAuth)" for m in saved), "every memory says which agent saved it", saved)
    changes = [e for e in api("GET", "/api/activity?limit=50")["entries"] if e.get("write")]
    expect([e["what"] for e in changes[:4]] == ["forget", "remember", "remember", "remember"], "every change is in the activity log", [e["what"] for e in changes[:4]])
    undone = api("POST", f"/api/activity/{changes[0]['id']}/undo", {})
    expect(undone["done"].startswith("Brought back"), "the person undoes the agent's forget", undone)
    for m in api("GET", f"/api/memories?forgotten=1&q={MARK.replace(' ', '+')}")["memories"]:
        api("DELETE", f"/api/memories/{m['id']}?permanently=1")
    expect(api("GET", f"/api/memories?forgotten=1&q={MARK.replace(' ', '+')}")["memories"] == [], "and removes it all for good")
    print("Key in the link (Claude, ChatGPT)")
    await use(f"{base}/mcp/{key}", sent=empty)
    print("Authorization header (Grok, API clients)")
    await use(f"{base}/mcp", {"Authorization": f"Bearer {key}"}, sent=empty)
    print("Newest client defaults")
    async with Client(f"{base}/mcp/{key}") as client:
        expect(client.protocol_version == "2026-07-28", "automatic version negotiation settles on 2026-07-28, without a handshake", client.protocol_version)
        expect(len((await client.list_tools()).tools) == len(READ_TOOLS), f"{len(READ_TOOLS)} tools are offered to a key that only reads")
        result = await client.call_tool("get_longevity_briefing", {})
        expect(not result.is_error, "get_longevity_briefing answers")
        wrong = await client.call_tool("get_workouts", {"start_date": "2026-01-01"})
        expect(wrong.is_error and "from" in wrong.content[0].text, "an argument the tool does not know comes back with the ones it takes", wrong.content[0].text)
        await context(client)
    print("A key that may remember, with the newest client")
    writer = api("POST", "/api/tokens", {"name": "MCP check (writer)", "scope": "read", "writes": ["memory"]})
    async with Client(f"{base}/mcp/{writer['token']}") as client:
        expect(sorted(t.name for t in (await client.list_tools()).tools) == sorted(READ_TOOLS + WRITE_TOOLS), "a key allowed to remember is offered the tools that write")
        saved = await client.call_tool("remember", {"kind": "note", "text": f"{MARK}: stateless."})
        expect(not saved.is_error, "remember works without a handshake", saved.content[0].text)
        number = int(saved.content[0].text.split("#")[1].split(",")[0])
        expect(not (await client.call_tool("forget", {"id": number})).is_error, "and so does forget")
    api("DELETE", f"/api/memories/{number}?permanently=1")
    print("A key that may read part of the data")
    # Made before the writer is removed: a key made in the same second as the newest key was
    # removed gets its number again, and the record of a key starts at the second it was made.
    sleeper = api("POST", "/api/tokens", {"name": "MCP check (sleep only)", "scope": "read", "areas": ["sleep"]})
    api("DELETE", f"/api/tokens/{writer['id']}")
    await limited(f"{base}/mcp", {"Authorization": f"Bearer {sleeper['token']}"})
    async with Client(f"{base}/mcp/{sleeper['token']}") as client:
        expect(sorted(t.name for t in (await client.list_tools()).tools) == ["get_metrics", "get_sleep"], "the newest client is offered the same two tools")
        expect((await client.call_tool("get_events", {})).is_error, "and is refused the same way")
    read = api("GET", f"/api/activity?who={sleeper['id']}")["entries"]
    expect([e["outcome"] for e in read if e["what"] != "olna://context"][:2] == ["refused", "ok"] and any(e["what"] == "olna://context" and e["outcome"] == "refused" for e in read) and all(e["who"]["name"] == "MCP check (sleep only)" for e in read), "what it read and what it was refused is in the activity log", read[:3])
    api("DELETE", f"/api/tokens/{sleeper['id']}")
    print("Access control")
    await refused("no key is refused", f"{base}/mcp")
    await refused("an unknown key is refused", f"{base}/mcp", {"Authorization": "Bearer hale_r_" + "x" * 40})
    await refused("a phone token cannot read", f"{base}/mcp", {"Authorization": f"Bearer {phone['token']}"})
    for made in (agent, phone):
        api("DELETE", f"/api/tokens/{made['id']}")
    for connected in api("GET", "/api/status")["agents"]:
        api("DELETE", f"/api/oauth/grants/{connected['id']}")

    async def no_browser(url):
        raise RuntimeError("the person is asked to approve again")

    again = oauth(base, api, memory)
    again.context.redirect_handler = no_browser
    await refused("a revoked agent is sent back to the approval screen", f"{base}/mcp", auth=again)
    if empty:
        api("DELETE", "/api/data")
    await refused("a removed key is refused", f"{base}/mcp/{key}")
    print("\nALL CHECKS PASSED" if failures == 0 else f"\n{failures} CHECK(S) FAILED")
    sys.exit(1 if failures else 0)


asyncio.run(main())
