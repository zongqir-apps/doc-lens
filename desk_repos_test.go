package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"gopkg.in/yaml.v3"
)

func TestRepoConfigParsesGroupRoleAccent(t *testing.T) {
	raw := `
repositories:
  - id: alpha
    name: 阿尔法 (Alpha)
    path: /tmp/alpha
    route_prefix: /alpha
    description: desc
    group: 认知与财富
    accent: "#4f62d8"
  - id: root
    name: 全库总览 (Code Root)
    path: /tmp
    route_prefix: /files
    role: utility
`
	var cfg Config
	if err := yaml.Unmarshal([]byte(raw), &cfg); err != nil {
		t.Fatalf("yaml unmarshal failed: %v", err)
	}
	if len(cfg.Repositories) != 2 {
		t.Fatalf("expected 2 repos, got %d", len(cfg.Repositories))
	}
	if cfg.Repositories[0].Group != "认知与财富" || cfg.Repositories[0].Accent != "#4f62d8" {
		t.Fatalf("unexpected group/accent: %+v", cfg.Repositories[0])
	}
	if cfg.Repositories[1].Role != "utility" {
		t.Fatalf("unexpected role: %+v", cfg.Repositories[1])
	}
}

func TestRepoSummariesAndGlobalRecentDedup(t *testing.T) {
	rootDir := t.TempDir()
	subDir := filepath.Join(rootDir, "sublib")
	onlyMetaDir := filepath.Join(rootDir, "metaonly")
	if err := os.MkdirAll(subDir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(onlyMetaDir, 0755); err != nil {
		t.Fatal(err)
	}

	writeWithTime := func(path, content string, ts time.Time) {
		t.Helper()
		if err := os.WriteFile(path, []byte(content), 0644); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, ts, ts); err != nil {
			t.Fatal(err)
		}
	}

	base := time.Now().Add(-10 * time.Hour).Truncate(time.Second)
	writeWithTime(filepath.Join(subDir, "README.md"), "# readme", base.Add(8*time.Hour))
	writeWithTime(filepath.Join(subDir, "AGENTS.md"), "# agents", base.Add(7*time.Hour))
	writeWithTime(filepath.Join(subDir, "article-a.md"), "# A", base.Add(5*time.Hour))
	writeWithTime(filepath.Join(rootDir, "top-note.md"), "# Top", base.Add(6*time.Hour))
	writeWithTime(filepath.Join(onlyMetaDir, "README.md"), "# Meta Only", base.Add(2*time.Hour))

	repos := []RepoConfig{
		{ID: "sublib", Name: "子库 (Sub)", Path: subDir, RoutePrefix: "/sublib", Group: "G1"},
		{ID: "metaonly", Name: "元库 (Meta)", Path: onlyMetaDir, RoutePrefix: "/metaonly", Group: "G1"},
		{ID: "allroot", Name: "总库 (Root)", Path: rootDir, RoutePrefix: "/files", Role: "utility"},
	}
	rm := NewRepoManager(repos)
	defer rm.Close()

	summaries := rm.GetRepoSummaries()
	if len(summaries) != 3 {
		t.Fatalf("expected 3 summaries, got %d", len(summaries))
	}
	if summaries[0].DocCount != 3 {
		t.Fatalf("expected sublib doc_count=3, got %d", summaries[0].DocCount)
	}
	if summaries[0].LatestModTime != base.Add(5*time.Hour).Unix() {
		t.Fatalf("expected sublib latest_mod_time to prefer non-meta article-a.md (%d), got %d", base.Add(5*time.Hour).Unix(), summaries[0].LatestModTime)
	}
	if summaries[1].DocCount != 1 || summaries[1].LatestModTime != base.Add(2*time.Hour).Unix() {
		t.Fatalf("expected metaonly fallback to README.md modtime, got %+v", summaries[1])
	}
	if summaries[2].DocCount != 0 || summaries[2].LatestModTime != 0 {
		t.Fatalf("expected utility repo summary skipped (0/0), got %+v", summaries[2])
	}

	recentAll, err := rm.GetRecentFiles("all", 20)
	if err != nil {
		t.Fatalf("GetRecentFiles(all) failed: %v", err)
	}
	if len(recentAll) != 1 || recentAll[0].Name != "article-a.md" || recentAll[0].RepoID != "sublib" {
		t.Fatalf("expected only non-meta non-utility article-a.md, got %+v", recentAll)
	}

	// Single repo with only meta files falls back gracefully
	recentMeta, err := rm.GetRecentFiles("metaonly", 10)
	if err != nil {
		t.Fatalf("GetRecentFiles(metaonly) failed: %v", err)
	}
	if len(recentMeta) != 1 || recentMeta[0].Name != "README.md" {
		t.Fatalf("expected metaonly fallback to README.md, got %+v", recentMeta)
	}

	// Dedup test: when two non-utility repos overlap, sub-repo wins
	overlapRepos := []RepoConfig{
		{ID: "parent", Name: "Parent", Path: rootDir, RoutePrefix: "/parent"},
		{ID: "child", Name: "Child", Path: subDir, RoutePrefix: "/child"},
	}
	rmOverlap := NewRepoManager(overlapRepos)
	defer rmOverlap.Close()

	overlapRecent, err := rmOverlap.GetRecentFiles("all", 20)
	if err != nil {
		t.Fatalf("overlap GetRecentFiles(all) failed: %v", err)
	}
	if len(overlapRecent) != 2 {
		t.Fatalf("expected 2 deduped non-meta docs, got %+v", overlapRecent)
	}
	if overlapRecent[0].Name != "top-note.md" || overlapRecent[0].RepoID != "parent" {
		t.Fatalf("expected newest top-note.md from parent first, got %+v", overlapRecent[0])
	}
	if overlapRecent[1].Name != "article-a.md" || overlapRecent[1].RepoID != "child" {
		t.Fatalf("expected article-a.md owned by child (not parent), got %+v", overlapRecent[1])
	}
}

func TestAgentSkillDenoisingInSummariesAndRecent(t *testing.T) {
	rootDir := t.TempDir()
	mixedDir := filepath.Join(rootDir, "mixed")
	skillsOnlyDir := filepath.Join(rootDir, "skillsonly")

	writeWithTime := func(rel string, content string, ts time.Time) {
		t.Helper()
		full := filepath.Join(rootDir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(full), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0644); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(full, ts, ts); err != nil {
			t.Fatal(err)
		}
	}

	base := time.Now().Add(-12 * time.Hour).Truncate(time.Second)
	writeWithTime("mixed/article.md", "# Article", base.Add(1*time.Hour))
	writeWithTime("mixed/README.md", "# README", base.Add(2*time.Hour))
	writeWithTime("mixed/.agents/skills/s1/SKILL.md", "# S1", base.Add(8*time.Hour))
	writeWithTime("mixed/.agents/skills/s1/references/ref.md", "# Ref", base.Add(9*time.Hour))
	writeWithTime("mixed/.agent/skills/s2/SKILL.md", "# S2", base.Add(10*time.Hour))
	writeWithTime("mixed/SKILL.md", "# Root Skill", base.Add(11*time.Hour))
	writeWithTime("skillsonly/.agents/skills/only/SKILL.md", "# Only Skill", base.Add(6*time.Hour))

	rm := NewRepoManager([]RepoConfig{
		{ID: "mixed", Name: "Mixed", Path: mixedDir, RoutePrefix: "/mixed"},
		{ID: "skillsonly", Name: "Skills Only", Path: skillsOnlyDir, RoutePrefix: "/skillsonly"},
	})
	defer rm.Close()

	summaries := rm.GetRepoSummaries()
	if len(summaries) != 2 {
		t.Fatalf("expected 2 summaries, got %d", len(summaries))
	}
	if summaries[0].LatestModTime != base.Add(1*time.Hour).Unix() {
		t.Fatalf("expected mixed LatestModTime to prefer article.md (%d), got %d", base.Add(1*time.Hour).Unix(), summaries[0].LatestModTime)
	}
	if summaries[1].LatestModTime != base.Add(6*time.Hour).Unix() {
		t.Fatalf("expected skillsonly LatestModTime fallback to SKILL.md (%d), got %d", base.Add(6*time.Hour).Unix(), summaries[1].LatestModTime)
	}

	recentAll, err := rm.GetRecentFiles("all", 20)
	if err != nil {
		t.Fatalf("GetRecentFiles(all) failed: %v", err)
	}
	if len(recentAll) != 1 || recentAll[0].Path != "article.md" || recentAll[0].RepoID != "mixed" {
		t.Fatalf("expected GetRecentFiles(all) to return only mixed/article.md, got %+v", recentAll)
	}

	recentMixed, err := rm.GetRecentFiles("mixed", 20)
	if err != nil {
		t.Fatalf("GetRecentFiles(mixed) failed: %v", err)
	}
	if len(recentMixed) != 2 || recentMixed[0].Path != "README.md" || recentMixed[1].Path != "article.md" {
		t.Fatalf("expected GetRecentFiles(mixed) to exclude .agents/.agent/SKILL.md and keep README.md + article.md, got %+v", recentMixed)
	}

	recentSkillsOnly, err := rm.GetRecentFiles("skillsonly", 10)
	if err != nil {
		t.Fatalf("GetRecentFiles(skillsonly) failed: %v", err)
	}
	if len(recentSkillsOnly) != 1 || recentSkillsOnly[0].Path != ".agents/skills/only/SKILL.md" {
		t.Fatalf("expected skillsonly fallback to SKILL.md, got %+v", recentSkillsOnly)
	}
}
