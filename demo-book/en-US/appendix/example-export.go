//go:build ignore

package main

import (
	"fmt"
	"log"
)

// ExampleStaticBookExport demonstrates invoking the standalone static book exporter from Go.
func ExampleStaticBookExport() {
	report, err := BuildStaticPages(BuildPagesOptions{
		Dir:           "./demo-book",
		OutDir:        "./dist-pages",
		Title:         "DocLens Showcase",
		Subtitle:      "Zero-backend static handbook exported by Go",
		RoutePrefix:   "/book",
		NoLocalFolder: false,
	})
	if err != nil {
		log.Fatalf("export failed: %v", err)
	}
	fmt.Printf("exported %d docs and %d OG pages into %s\n", report.Docs, report.OGPages, report.OutDir)
}
