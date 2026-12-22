#!/bin/bash
# Real native runtimes and ROS actions, on an isolated DDS graph with a fake arm.
set -euo pipefail
cd "$(dirname "$0")/.."
docker build -f infra/docker/Dockerfile.ros -t robo-boy-bt-runtime:test .
docker build -f infra/docker/Dockerfile.bt-test -t robo-boy-bt:test .
docker run --rm --name robo-boy-bt-test robo-boy-bt:test
