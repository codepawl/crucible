# Mean FLIP error between two pictures (0 means identical). Prints "mean FLIP <value>".
#   flip-pair.py <reference.png> <test.png> [--heat <heat-map.png>]
# With no arguments it compares artifacts/forest-pair/plain.png and cards.png. scripts/parity-backends.mjs runs it for every scene.
import sys

import flip_evaluator
import numpy as np
from PIL import Image


def load(path):
    return np.asarray(Image.open(path).convert("RGB"), dtype=np.float32) / 255


def main(arguments):
    heat_path = None
    if "--heat" in arguments:
        index = arguments.index("--heat")
        heat_path = arguments[index + 1]
        del arguments[index:index + 2]
    reference_path, test_path = arguments[:2] if len(arguments) >= 2 else ("artifacts/forest-pair/plain.png", "artifacts/forest-pair/cards.png")
    heat_map, mean_error, _ = flip_evaluator.evaluate(load(reference_path), load(test_path), "LDR", inputsRGB=True)
    if heat_path:
        Image.fromarray((np.clip(heat_map, 0, 1) * 255).round().astype(np.uint8)).save(heat_path)
    print(f"mean FLIP {mean_error:.4f}")


main(sys.argv[1:])
