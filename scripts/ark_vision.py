from __future__ import annotations

import argparse
import os
import sys


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Call Volcano Ark LAS vision understanding.")
    parser.add_argument("--prompt-path", required=True)
    parser.add_argument("--system-path", required=True)
    parser.add_argument("--model", required=True)
    parser.add_argument("--inference-type", default="online")
    parser.add_argument("--temperature", type=float, default=0.2)
    parser.add_argument("--video-path")
    return parser.parse_args()


def read_text(path: str) -> str:
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def collect_first_value(df, column: str):
    collected = df.collect()
    data = collected.to_pydict()
    values = data.get(column) or []
    if not values:
        raise RuntimeError(f"LAS result column {column!r} is empty")
    return values[0]


def main() -> int:
    args = parse_args()
    if not os.getenv("LAS_API_KEY"):
        raise RuntimeError("LAS_API_KEY is required")

    import daft
    from daft import col
    from daft.las.functions.ark_llm.ark_llm_vision_understanding import (
        ArkLLMVisionUnderstanding,
    )
    from daft.las.functions.udf import las_udf

    if hasattr(daft, "set_execution_config"):
        daft.set_execution_config(min_cpu_per_task=0)

    prompt = read_text(args.prompt_path)
    system_text = read_text(args.system_path)

    construct_args = {
        "model": args.model,
        "system_text": system_text,
        "inference_type": args.inference_type,
        "temperature": args.temperature,
    }

    samples = {"texts": [prompt]}
    if args.video_path:
        construct_args["source_type"] = "binary"
        construct_args["video_format"] = "mp4"
        with open(args.video_path, "rb") as f:
            samples["videos"] = [f.read()]

    df = daft.from_pydict(samples)
    ark_udf = las_udf(
        ArkLLMVisionUnderstanding,
        construct_args=construct_args,
    )

    if args.video_path:
        df = df.with_column("llm_result", ark_udf(videos=col("videos"), texts=col("texts")))
    else:
        df = df.with_column("llm_result", ark_udf(texts=col("texts")))

    result = collect_first_value(df, "llm_result")
    if isinstance(result, dict):
        result = result.get("llm_result", "")
    if result is None:
        result = ""

    sys.stdout.write(str(result).strip())
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        raise SystemExit(1)
