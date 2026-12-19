# Feature state — fstale

feature: fstale
title: Running feature
run-mode: autonomous
plan-approved: yes
base: main
feature-branch: feature/fstale-work
phase: coding
updated: 2026-12-10T10:00:00Z
gate-shown: yes

## Stories

story s1: status=committed title=First story blockers= commit=aaaaaaa attempts=1
story s2: status=running step=code title=Second story blockers=s1 attempts=1
story s3: status=pending title=Third story blockers=s2 attempts=0
