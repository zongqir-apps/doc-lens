//go:build ignore

package main

import (
	"fmt"
	"log"
)

// ExampleStaticBookExport 演示如何在代码或 CI 中直接调用单书静态打包能力。
func ExampleStaticBookExport() {
	report, err := BuildStaticPages(BuildPagesOptions{
		Dir:           "./demo-book",
		OutDir:        "./dist-pages",
		Title:         "DocLens 零后端静态书演示手册",
		Subtitle:      "Go 单二进制导出，零后端部署 Cloudflare Pages",
		RoutePrefix:   "/book",
		NoLocalFolder: false,
	})
	if err != nil {
		log.Fatalf("export failed: %v", err)
	}
	fmt.Printf("exported %d docs and %d OG pages into %s\n", report.Docs, report.OGPages, report.OutDir)
}
