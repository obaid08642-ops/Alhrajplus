"""Points-only economy: the cash wallet endpoints are retired (410).

Owner decision: the platform never holds money. Balances are points
(Coins) only — earned via welcome/referral/share rewards and spent on
listing promotion. Every legacy cash endpoint must refuse honestly
instead of minting, moving, or displaying a SAR balance.
"""
import asyncio

import pytest
from fastapi import HTTPException

import server

USER = {"id": "user-1", "role": "user"}
ADMIN = {"id": "admin-1", "role": "admin"}


def _status(coro):
    async def _run():
        with pytest.raises(HTTPException) as exc:
            await coro
        return exc.value.status_code

    return asyncio.run(_run())


def test_wallet_me_retired():
    assert _status(server.wallet_me(USER)) == 410


def test_wallet_transactions_retired():
    assert _status(server.wallet_transactions(50, USER)) == 410


def test_wallet_topup_retired():
    body = server.WalletTopupIn(amount=100, idempotency_key="test-topup-1")
    assert _status(server.wallet_topup(body, ADMIN)) == 410


def test_wallet_spend_retired():
    body = server.WalletSpendIn(amount=10, purpose="boost", idempotency_key="test-spend-1")
    assert _status(server.wallet_spend(body, USER)) == 410


def test_cash_welcome_bonus_stays_retired():
    assert _status(server.wallet_claim_welcome_bonus(USER)) == 410
