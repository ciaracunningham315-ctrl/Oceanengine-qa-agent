"""Run the independent evaluator with the same private settings as the demo."""
import os
import sys

from check_models import ROOT, settings

if __name__ == "__main__":
    os.execve(sys.executable, [sys.executable, str(ROOT/"eval/eval_runner.py"), *sys.argv[1:]], settings())
