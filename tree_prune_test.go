package main

import "testing"

func TestPruneTreeNode(t *testing.T) {
	root := &TreeNode{
		Name:  "all-code",
		Path:  "",
		IsDir: true,
		Children: []*TreeNode{
			{
				Name:  "tool",
				Path:  "tool",
				IsDir: true,
				Children: []*TreeNode{
					{
						Name:  "doc-lens",
						Path:  "tool/doc-lens",
						IsDir: true,
						Children: []*TreeNode{
							{
								Name:  "web",
								Path:  "tool/doc-lens/web",
								IsDir: true,
								Children: []*TreeNode{
									{Name: "app.js", Path: "tool/doc-lens/web/app.js", IsDir: false, Ext: ".js"},
								},
							},
						},
					},
				},
			},
			{Name: "README.md", Path: "README.md", IsDir: false, Ext: ".md"},
		},
	}

	// 1. Root with maxDepth=2 truncates at tool/doc-lens
	pruned, ok := PruneTreeNode(root, "", 2)
	if !ok || pruned == nil {
		t.Fatalf("expected root prune to succeed")
	}
	if !pruned.HasChildren || pruned.ChildrenTruncated {
		t.Fatalf("root should have untruncated children: %+v", pruned)
	}
	tool := pruned.Children[0]
	if tool.Name != "tool" || tool.ChildrenTruncated || len(tool.Children) != 1 {
		t.Fatalf("unexpected tool node at depth 1: %+v", tool)
	}
	docLens := tool.Children[0]
	if !docLens.HasChildren || !docLens.ChildrenTruncated || len(docLens.Children) != 0 {
		t.Fatalf("expected doc-lens truncated at depth 2, got: %+v", docLens)
	}

	// 2. Subtree query for tool/doc-lens
	sub, ok := PruneTreeNode(root, "tool/doc-lens", 2)
	if !ok || sub == nil || sub.Path != "tool/doc-lens" {
		t.Fatalf("expected subtree tool/doc-lens, got ok=%v node=%+v", ok, sub)
	}
	if len(sub.Children) != 1 || sub.Children[0].Name != "web" || len(sub.Children[0].Children) != 1 {
		t.Fatalf("expected web/app.js inside subtree, got: %+v", sub.Children)
	}

	// 3. Missing directory or traversal returns false
	if _, ok := PruneTreeNode(root, "tool/missing", 2); ok {
		t.Fatalf("expected missing directory to return false")
	}
	if _, ok := PruneTreeNode(root, "../escape", 2); ok {
		t.Fatalf("expected path traversal to return false")
	}
}
