# Arbitrage Scanner

## Aggregator discovery costs

Phase 1 uses curated parsers and does not need new API keys.

Phase 2 uses `SEARCH_BACKEND=brave` by default when enabled. Brave Search is capped in this app at 1 query every 2 seconds and discovery pauses after 1,800 queries in the current month.

Phase 3 uses `LLM_BACKEND=openai` or `LLM_BACKEND=anthropic` for confirmed discovered sources with `parser_id=llm-generic`. LLM extraction is intended for the slower discovery cadence, not every 5-minute curated-source pass. Estimated cost is roughly `$0.001` per page with small models. With 20 confirmed discovered sources extracted twice per day, that is about `$1.20/month`; with 100 sources, about `$6/month`. `LLM_DAILY_BUDGET_USD` is a hard daily cap.

Discovered sources are never enabled automatically. Review them at `/sources.html`, preview the extracted rows, and confirm only sources whose rows visually match the original page.
