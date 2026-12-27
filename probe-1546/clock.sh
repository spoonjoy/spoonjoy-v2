#!/bin/bash
# Sets this machine's clock, then restarts the server on it and waits until it answers.
sudo timedatectl set-ntp false || true
sudo systemctl stop chrony systemd-timesyncd 2>/dev/null || true
sudo date -u -s "$1"
docker restart sj > /dev/null
for i in $(seq 1 90); do curl -sf http://localhost:8080/health/ready > /dev/null && exit 0; sleep 1; done
docker logs sj | tail -20; exit 1
