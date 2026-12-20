package main

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	maxUserFavorites       = 500
	maxUserRecentReads     = 100
	maxUserScrollPositions = 1000
	maxUserFieldRunes      = 512
)

func clampUserStr(s string, maxRunes int) string {
	s = strings.TrimSpace(s)
	if rs := []rune(s); len(rs) > maxRunes {
		return string(rs[:maxRunes])
	}
	return s
}

type UserFavoriteItem struct {
	Type      string `json:"type"`
	Path      string `json:"path"`
	FullRoute string `json:"fullRoute,omitempty"`
	Name      string `json:"name"`
	RepoID    string `json:"repoId,omitempty"`
	RepoName  string `json:"repoName,omitempty"`
	Timestamp int64  `json:"timestamp"`
}

type UserRecentRead struct {
	Path      string `json:"path"`
	Name      string `json:"name"`
	RepoID    string `json:"repoId,omitempty"`
	RepoName  string `json:"repoName,omitempty"`
	Excerpt   string `json:"excerpt,omitempty"`
	Timestamp int64  `json:"timestamp"`
}

type UserScrollPos struct {
	Top       float64 `json:"top"`
	Ratio     float64 `json:"ratio"`
	UpdatedAt int64   `json:"updatedAt"`
}

type UserState struct {
	Favorites          []UserFavoriteItem       `json:"favorites"`
	RecentReads        []UserRecentRead         `json:"recent_reads"`
	ScrollPositions    map[string]UserScrollPos `json:"scroll_positions"`
	FavoritesUpdatedAt int64                    `json:"favorites_updated_at,omitempty"`
	RecentUpdatedAt    int64                    `json:"recent_updated_at,omitempty"`
	PositionsUpdatedAt int64                    `json:"positions_updated_at,omitempty"`
	UpdatedAt          int64                    `json:"updated_at"`
}

type UserStatePatch struct {
	Favorites          *[]UserFavoriteItem      `json:"favorites,omitempty"`
	RecentReads        *[]UserRecentRead        `json:"recent_reads,omitempty"`
	ScrollPositions    map[string]UserScrollPos `json:"scroll_positions,omitempty"`
	FavoritesUpdatedAt int64                    `json:"favorites_updated_at,omitempty"`
	RecentUpdatedAt    int64                    `json:"recent_updated_at,omitempty"`
	PositionsUpdatedAt int64                    `json:"positions_updated_at,omitempty"`
}

type UserStateManager struct {
	mu    sync.Mutex
	file  string
	state UserState
}

func NewUserStateManager(stateDir string) *UserStateManager {
	um := &UserStateManager{
		file: filepath.Join(stateDir, "user_state.json"),
		state: UserState{
			Favorites:       []UserFavoriteItem{},
			RecentReads:     []UserRecentRead{},
			ScrollPositions: make(map[string]UserScrollPos),
		},
	}
	if data, err := os.ReadFile(um.file); err == nil {
		var loaded UserState
		if json.Unmarshal(data, &loaded) == nil {
			um.state = normalizeUserState(loaded)
		}
	}
	return um
}

func normalizeUserState(in UserState) UserState {
	out := UserState{
		Favorites:          sanitizeFavorites(in.Favorites),
		RecentReads:        sanitizeRecentReads(in.RecentReads),
		ScrollPositions:    sanitizeScrollPositions(in.ScrollPositions),
		FavoritesUpdatedAt: in.FavoritesUpdatedAt,
		RecentUpdatedAt:    in.RecentUpdatedAt,
		PositionsUpdatedAt: in.PositionsUpdatedAt,
		UpdatedAt:          in.UpdatedAt,
	}
	return out
}

func sanitizeFavorites(items []UserFavoriteItem) []UserFavoriteItem {
	if len(items) == 0 {
		return []UserFavoriteItem{}
	}
	out := make([]UserFavoriteItem, 0, min(len(items), maxUserFavorites))
	seen := make(map[string]struct{}, len(items))
	for _, it := range items {
		it.Path = clampUserStr(it.Path, maxUserFieldRunes*2)
		if it.Path == "" {
			continue
		}
		if it.Type != "dir" {
			it.Type = "file"
		}
		it.FullRoute = clampUserStr(it.FullRoute, maxUserFieldRunes*2)
		it.RepoID = clampUserStr(it.RepoID, maxUserFieldRunes)
		it.RepoName = clampUserStr(it.RepoName, maxUserFieldRunes)
		it.Name = clampUserStr(it.Name, maxUserFieldRunes)
		if it.Name == "" {
			it.Name = filepath.Base(it.Path)
		}
		key := it.Type + "|" + it.RepoID + "|" + it.Path
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, it)
		if len(out) >= maxUserFavorites {
			break
		}
	}
	return out
}

func sanitizeRecentReads(items []UserRecentRead) []UserRecentRead {
	if len(items) == 0 {
		return []UserRecentRead{}
	}
	out := make([]UserRecentRead, 0, min(len(items), maxUserRecentReads))
	seen := make(map[string]struct{}, len(items))
	for _, it := range items {
		it.Path = clampUserStr(it.Path, maxUserFieldRunes*2)
		if it.Path == "" {
			continue
		}
		if _, dup := seen[it.Path]; dup {
			continue
		}
		seen[it.Path] = struct{}{}
		it.RepoID = clampUserStr(it.RepoID, maxUserFieldRunes)
		it.RepoName = clampUserStr(it.RepoName, maxUserFieldRunes)
		it.Name = clampUserStr(it.Name, maxUserFieldRunes)
		it.Excerpt = clampUserStr(it.Excerpt, 180)
		if it.Name == "" {
			it.Name = filepath.Base(it.Path)
		}
		out = append(out, it)
		if len(out) >= maxUserRecentReads {
			break
		}
	}
	return out
}

func sanitizeScrollPositions(src map[string]UserScrollPos) map[string]UserScrollPos {
	out := make(map[string]UserScrollPos)
	if len(src) == 0 {
		return out
	}
	type entry struct {
		path string
		pos  UserScrollPos
	}
	list := make([]entry, 0, len(src))
	for k, v := range src {
		p := strings.TrimSpace(k)
		if p == "" || v.Top < 0 {
			continue
		}
		if v.Ratio < 0 {
			v.Ratio = 0
		}
		if v.Ratio > 1 {
			v.Ratio = 1
		}
		list = append(list, entry{path: p, pos: v})
	}
	if len(list) > maxUserScrollPositions {
		sort.Slice(list, func(i, j int) bool {
			return list[i].pos.UpdatedAt > list[j].pos.UpdatedAt
		})
		list = list[:maxUserScrollPositions]
	}
	for _, e := range list {
		out[e.path] = e.pos
	}
	return out
}

func (um *UserStateManager) saveLocked() error {
	if um.file == "" {
		return nil
	}
	data, err := json.MarshalIndent(um.state, "", "  ")
	if err != nil {
		return err
	}
	tmp := um.file + ".tmp"
	if err := os.WriteFile(tmp, data, 0600); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, um.file); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func cloneUserState(src UserState) UserState {
	cp := UserState{
		Favorites:          make([]UserFavoriteItem, len(src.Favorites)),
		RecentReads:        make([]UserRecentRead, len(src.RecentReads)),
		ScrollPositions:    make(map[string]UserScrollPos, len(src.ScrollPositions)),
		FavoritesUpdatedAt: src.FavoritesUpdatedAt,
		RecentUpdatedAt:    src.RecentUpdatedAt,
		PositionsUpdatedAt: src.PositionsUpdatedAt,
		UpdatedAt:          src.UpdatedAt,
	}
	copy(cp.Favorites, src.Favorites)
	copy(cp.RecentReads, src.RecentReads)
	for k, v := range src.ScrollPositions {
		cp.ScrollPositions[k] = v
	}
	return cp
}

func (um *UserStateManager) Snapshot() UserState {
	if um == nil {
		return UserState{
			Favorites:       []UserFavoriteItem{},
			RecentReads:     []UserRecentRead{},
			ScrollPositions: make(map[string]UserScrollPos),
		}
	}
	um.mu.Lock()
	defer um.mu.Unlock()
	return cloneUserState(um.state)
}

func (um *UserStateManager) ApplyPatch(patch UserStatePatch) (UserState, error) {
	um.mu.Lock()
	defer um.mu.Unlock()

	prev := cloneUserState(um.state)
	now := time.Now().UnixMilli()
	if patch.Favorites != nil {
		curFavTS := um.state.FavoritesUpdatedAt
		if curFavTS == 0 {
			curFavTS = um.state.UpdatedAt
		}
		if patch.FavoritesUpdatedAt == 0 || patch.FavoritesUpdatedAt >= curFavTS {
			um.state.Favorites = sanitizeFavorites(*patch.Favorites)
			if patch.FavoritesUpdatedAt > 0 {
				um.state.FavoritesUpdatedAt = patch.FavoritesUpdatedAt
			} else {
				um.state.FavoritesUpdatedAt = now
			}
		}
	}
	if patch.RecentReads != nil {
		curRecentTS := um.state.RecentUpdatedAt
		if curRecentTS == 0 {
			curRecentTS = um.state.UpdatedAt
		}
		if patch.RecentUpdatedAt == 0 || patch.RecentUpdatedAt >= curRecentTS {
			um.state.RecentReads = sanitizeRecentReads(*patch.RecentReads)
			if patch.RecentUpdatedAt > 0 {
				um.state.RecentUpdatedAt = patch.RecentUpdatedAt
			} else {
				um.state.RecentUpdatedAt = now
			}
		}
	}
	if len(patch.ScrollPositions) > 0 {
		if um.state.ScrollPositions == nil {
			um.state.ScrollPositions = make(map[string]UserScrollPos)
		}
		for k, v := range patch.ScrollPositions {
			p := clampUserStr(k, maxUserFieldRunes*2)
			if p == "" || v.Top < 0 {
				continue
			}
			if v.UpdatedAt <= 0 {
				v.UpdatedAt = now
			}
			prevPos, exists := um.state.ScrollPositions[p]
			if !exists || v.UpdatedAt >= prevPos.UpdatedAt {
				um.state.ScrollPositions[p] = v
			}
		}
		um.state.ScrollPositions = sanitizeScrollPositions(um.state.ScrollPositions)
		if patch.PositionsUpdatedAt > um.state.PositionsUpdatedAt {
			um.state.PositionsUpdatedAt = patch.PositionsUpdatedAt
		} else if patch.PositionsUpdatedAt == 0 {
			um.state.PositionsUpdatedAt = now
		}
	}
	um.state.UpdatedAt = now
	if err := um.saveLocked(); err != nil {
		um.state = prev
		return UserState{}, err
	}
	return cloneUserState(um.state), nil
}

func (a *App) handleUserState(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	if a.us == nil {
		writeJSON(w, http.StatusOK, UserState{
			Favorites:       []UserFavoriteItem{},
			RecentReads:     []UserRecentRead{},
			ScrollPositions: make(map[string]UserScrollPos),
		})
		return
	}
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, http.StatusOK, a.us.Snapshot())
	case http.MethodPut, http.MethodPost:
		var patch UserStatePatch
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&patch); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid json request")
			return
		}
		updated, err := a.us.ApplyPatch(patch)
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, "failed to persist user state")
			return
		}
		writeJSON(w, http.StatusOK, updated)
	default:
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}
