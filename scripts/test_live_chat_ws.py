#!/usr/bin/env python3
"""Live probe (NOT a unit test): unauthenticated chat WS must not open.

Usage: python3 scripts/test_live_chat_ws.py wss://<staging-host>
The base is required explicitly -- there is no production default,
so test discovery or an accidental run can never hit production.
"""
import asyncio
import sys


async def main(base):
    import websockets
    uri = base.rstrip('/') + '/api/ws/chat'
    try:
        async with websockets.connect(uri, open_timeout=20, close_timeout=5) as ws:
            print('UNAUTHENTICATED_SOCKET_OPENED_UNEXPECTEDLY')
            try:
                await asyncio.wait_for(ws.recv(), timeout=3)
            except Exception:
                pass
    except websockets.exceptions.ConnectionClosedError as exc:
        print('UNAUTH_CLOSE_CODE=', exc.code)
    except Exception as exc:
        print('CONNECT_ERROR=', type(exc).__name__, str(exc))


if __name__ == '__main__':
    if len(sys.argv) < 2:
        print(__doc__)
        raise SystemExit(2)
    asyncio.run(main(sys.argv[1]))
