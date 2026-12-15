# Feature state — fstuck

feature: fstuck
title: Stuck feature
run-mode: autonomous
plan-approved: yes
base: main
feature-branch: feature/fstuck-work
phase: coding
updated: 2026-12-10T10:00:00Z
gate-shown: yes

## Stories

story s1: status=committed title=First story blockers= commit=aaaaaaa attempts=1
story s2: status=stuck step=tests title=Second story blockers=s1 attempts=3
story s3: status=held title=Third story blockers=s2 attempts=0
