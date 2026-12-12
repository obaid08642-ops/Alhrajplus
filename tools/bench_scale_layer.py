#!/usr/bin/env python3
"""Micro-benchmarks for backend/scale_layer.py (memory mode).

These measure per-operation CPU cost on THIS machine only -- they
bound how much headroom the layer itself consumes, they are not a
capacity claim. Run: python tools/bench_scale_layer.py
"""
import asyncio
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..",
                                "backend"))
import scale_layer as sl  # noqa: E402


async def bench(name, coro_factory, n):
    t0 = time.perf_counter()
    await coro_factory(n)
    dt = time.perf_counter() - t0
    print(f"{name:34s} {n:7d} ops  {dt:6.2f}s  "
          f"{n / dt:10.0f} ops/s  {dt / n * 1e6:7.1f} us/op")


async def main():
    cfg = sl.ScaleConfig(redis_url="")
    cache = sl.AsyncCache(cfg)
    await cache.set("listings:SA", "hot", {"items": list(range(20))})

    async def cache_hits(n):
        for _ in range(n):
            await cache.get("listings:SA", "hot")

    async def cache_sets(n):
        for i in range(n):
            await cache.set("listings:SA", f"k{i % 1000}",
                            {"items": list(range(20))})

    rl = sl.RateLimiter(cfg)

    async def rl_checks(n):
        for i in range(n):
            await rl.check("listings", f"10.0.{i % 250}.{i % 250}",
                           100000)

    queue = sl.JobQueue(sl.ScaleConfig(redis_url="",
                                       queue_memory_cap=200000))
    done = [0]

    async def handler(payload):
        done[0] += 1

    async def queue_roundtrip(n):
        for i in range(n):
            await queue.enqueue("notify", {"i": i})
        stop = asyncio.Event()
        task = asyncio.ensure_future(queue.run_worker(
            {"notify": handler}, concurrency=16, stop=stop))
        while done[0] < n:
            await asyncio.sleep(0.02)
        stop.set()
        await task

    bus = sl.EventBus(cfg)
    received = [0]

    async def on_msg(env):
        received[0] += 1
    bus.on_message(on_msg)

    async def bus_publish(n):
        for i in range(n):
            await bus.publish(f"user-{i % 1000}",
                              {"target": "u", "payload": {"x": i}})

    await bench("cache get (memory hit)", cache_hits, 20000)
    await bench("cache set (memory)", cache_sets, 20000)
    await bench("rate-limit check (memory)", rl_checks, 20000)
    await bench("queue enqueue+consume (memory)", queue_roundtrip,
                5000)
    await bench("event bus publish (memory)", bus_publish, 20000)
    print("capacity model:")
    for users in (1_000, 10_000, 50_000, 100_000, 500_000):
        print(" ", sl.capacity_model(users))


if __name__ == "__main__":
    asyncio.run(main())
