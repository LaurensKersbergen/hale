#!/usr/bin/env python3
"""Connects to a Hale server with the official MCP client, the way an assistant does.

    pip install "mcp>=2"
    python scripts/mcp-check.py <server url> <owner key>

Signs in as the owner to create an agent key and a phone token, then covers both ways of
passing the key (in the link, and as an Authorization header), the tools, and what
is refused. On a server without data it also sends a step count with the phone token and
checks that the assistant reads it. Everything it creates is removed again at the end.
"""
import asyncio
import json
import sys
import urllib.request
from datetime import datetime, timedelta, timezone

from mcp import Client, ClientSession
from mcp.client.streamable_http import create_mcp_http_client, streamable_http_client

failures = 0
SENT_STEPS = "4321"


def expect(ok, what, detail=""):
    global failures
    failures += 0 if ok else 1
    print(f"  {'ok  ' if ok else 'FAIL'}  {what}{'' if ok else ' ' + str(detail)}")


async def use(url, headers=None, sent=False):
    http = create_mcp_http_client(headers=headers) if headers else None
    async with streamable_http_client(url, http_client=http) as streams:
        async with ClientSession(streams[0], streams[1]) as session:
            init = await session.initialize()
            expect(init.server_info.name == "hale", f"handshake, protocol {init.protocol_version}")
            await session.send_ping()
            tools = sorted(t.name for t in (await session.list_tools()).tools)
            expect(tools == ["get_events", "get_longevity_briefing", "get_metrics", "get_sleep", "get_sources", "get_workouts", "list_metrics"], "seven tools are offered", tools)
            briefing = await session.call_tool("get_longevity_briefing", {})
            expect(not briefing.is_error and briefing.content[0].text.startswith("Longevity briefing"), "get_longevity_briefing answers")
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


async def refused(what, url, headers=None):
    try:
        await asyncio.wait_for(use(url, headers), 20)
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
    print("Key in the link (Claude, ChatGPT)")
    await use(f"{base}/mcp/{key}", sent=empty)
    print("Authorization header (Grok, API clients)")
    await use(f"{base}/mcp", {"Authorization": f"Bearer {key}"}, sent=empty)
    print("Newest client defaults")
    async with Client(f"{base}/mcp/{key}") as client:
        result = await client.call_tool("get_longevity_briefing", {})
        expect(not result.is_error, f"automatic version negotiation settles on {client.protocol_version}")
    print("Access control")
    await refused("no key is refused", f"{base}/mcp")
    await refused("an unknown key is refused", f"{base}/mcp", {"Authorization": "Bearer hale_r_" + "x" * 40})
    await refused("a phone token cannot read", f"{base}/mcp", {"Authorization": f"Bearer {phone['token']}"})
    for made in (agent, phone):
        api("DELETE", f"/api/tokens/{made['id']}")
    if empty:
        api("DELETE", "/api/data")
    await refused("a removed key is refused", f"{base}/mcp/{key}")
    print("\nALL CHECKS PASSED" if failures == 0 else f"\n{failures} CHECK(S) FAILED")
    sys.exit(1 if failures else 0)


asyncio.run(main())
