# frozen_string_literal: true

require_relative "test_helper"
require "fileutils"
require "open3"
require "tmpdir"

# What bin/sync lets into this repository.
#
# The mirror is `rsync --delete`, so whatever an export carries becomes this repository's truth,
# and every refusal has to happen before anything is copied: an incomplete export, the other kind,
# a note beside the pages, an edit to a file this repository authors. Authoring screenshots never cross,
# and neither does what the export packs beside the design to open its pages from a folder.
# Each test runs a copy of bin/sync in a throwaway checkout, set to the export kind under test,
# because the script resolves its target from its own location and a real run would mirror over
# this repository.
class SyncTest < Minitest::Test
  SCRIPT = File.expand_path("../bin/sync", __dir__)

  def teardown
    FileUtils.rm_rf(@root) if @root
  end

  test "a project export is mirrored into pages with its design-system snapshot" do
    checkout(kind: "project")
    project_export

    status, out = sync

    assert status.success?, out
    assert_path_exists File.join(@root, "pages/surface.html")
    assert_path_exists File.join(@root, "pages/ds/shared/components/bundle.js")
  end

  test "a project export from before the Design System format is mirrored with its _ds snapshot" do
    checkout(kind: "project")
    write(File.join(@export, "_ds/shared/_ds_manifest.json"), "{}")
    write(File.join(@export, "_ds/shared/readme.md"), "")
    write(File.join(@export, "surface.html"), "<main></main>")

    status, out = sync

    assert status.success?, out
    assert_path_exists File.join(@root, "pages/surface.html")
    assert_path_exists File.join(@root, "pages/_ds/shared/readme.md")
  end

  test "an export in the new layout replaces a mirrored _ds snapshot" do
    checkout(kind: "project")
    project_export
    write(File.join(@root, "pages/_ds/shared/_ds_manifest.json"), "{}")

    status, out = sync

    assert status.success?, out
    refute_path_exists File.join(@root, "pages/_ds")
    assert_path_exists File.join(@root, "pages/ds/shared/components/bundle.js")
  end

  test "a design system known by its design-system.json is mirrored into system" do
    checkout(kind: "system")
    system_export
    FileUtils.rm(File.join(@export, "_ds_manifest.json"))
    write(File.join(@export, "design-system.json"), "{}")

    status, out = sync

    assert status.success?, out
    assert_path_exists File.join(@root, "system/components/button.css")
  end

  test "with no source named, the export is the project zip Claude Design downloads" do
    checkout(kind: "project")
    project_export
    home = downloads("board-ds-project.zip" => @export)

    status, out = sync(source: nil, home: home)

    assert status.success?, out
    assert_path_exists File.join(@root, "pages/surface.html")
  end

  test "with no zip in Downloads, the export is the project folder unpacked there" do
    checkout(kind: "project")
    project_export
    home = downloads({})
    FileUtils.cp_r(@export, File.join(home, "Downloads/board-ds-project"))

    status, out = sync(source: nil, home: home)

    assert status.success?, out
    assert_path_exists File.join(@root, "pages/surface.html")
  end

  # A browser saves a second download beside the first under a numbered name.
  test "with several downloads of the export, the newest is mirrored and named" do
    ["board-ds-project_1.zip", "board-ds-project (1).zip"].each do |numbered|
      checkout(kind: "project")
      project_export
      home = downloads("board-ds-project.zip" => @export)
      File.write(File.join(@export, "surface.html"), "<main>newer</main>")
      downloads(numbered => @export)
      File.utime(Time.now - 60, Time.now - 60, File.join(home, "Downloads/board-ds-project.zip"))

      status, out = sync(source: nil, home: home)

      assert status.success?, out
      assert_equal "<main>newer</main>", File.read(File.join(@root, "pages/surface.html"))
      assert_includes out, numbered
      FileUtils.rm_rf(@root)
    end
  end

  test "an older numbered download does not replace a newer plain one" do
    checkout(kind: "project")
    project_export
    home = downloads("board-ds-project_1.zip" => @export)
    File.write(File.join(@export, "surface.html"), "<main>newer</main>")
    downloads("board-ds-project.zip" => @export)
    File.utime(Time.now - 60, Time.now - 60, File.join(home, "Downloads/board-ds-project_1.zip"))

    status, out = sync(source: nil, home: home)

    assert status.success?, out
    assert_equal "<main>newer</main>", File.read(File.join(@root, "pages/surface.html"))
  end

  test "a download under the repository's bare name is not taken for the export" do
    checkout(kind: "project")
    project_export
    home = downloads("board-ds.zip" => @export)

    status, out = sync(source: nil, home: home)

    refute status.success?
    assert_includes out, "board-ds-project.zip"
    refute_path_exists File.join(@root, "pages/surface.html")
  end

  test "what the export packs to open its pages from a folder is never mirrored" do
    checkout(kind: "project")
    project_export
    write(File.join(@export, "_runtime/open-from-disk.js"), "")
    write(File.join(@export, "_runtime/files/surface.html.js"), "")
    write(File.join(@export, "README.md"), "# board-ds — entire project\n")

    status, out = sync

    assert status.success?, out
    assert_path_exists File.join(@root, "pages/surface.html")
    refute_path_exists File.join(@root, "pages/_runtime")
    refute_path_exists File.join(@root, "pages/README.md")
    assert_path_exists File.join(@export, "_runtime/open-from-disk.js"), "the export itself is left as downloaded"
  end

  # Every export writes a new key into every page, the snapshot's included.
  test "two exports that differ only in their open-from-disk key mirror the same files" do
    checkout(kind: "project")
    project_export
    write(File.join(@export, "_runtime/open-from-disk.js"), "")
    mirrored = %w[first second].map do |key|
      page = ->(up) { %(<head><script src="#{up}_runtime/open-from-disk.js" data-key="#{key}" data-libraries="react"></script><script src="app.js"></script></head>\n) }
      write(File.join(@export, "surface.html"), page.call("./"))
      write(File.join(@export, "ds/shared/docs/type.html"), page.call("../../../"))

      status, out = sync

      assert status.success?, out
      %w[surface.html ds/shared/docs/type.html].map { |file| File.read(File.join(@root, "pages", file)) }
    end

    assert_equal mirrored.first, mirrored.last
    assert_equal [%(<head><script src="app.js"></script></head>\n)], mirrored.first.uniq
    assert_includes File.read(File.join(@export, "surface.html")), "second", "the export itself is left as downloaded"
  end

  test "the packing list an export renames beside the project's own readme is not a note" do
    checkout(kind: "project", upstream: ["system/readme.md:readme.md"])
    project_export
    write(File.join(@root, "system/readme.md"), "# board-ds\n")
    write(File.join(@export, "readme.md"), "# board-ds\n")
    write(File.join(@export, "_runtime/open-from-disk.js"), "")
    write(File.join(@export, "README-2.md"), "# board-ds — entire project\n")

    status, out = sync

    assert status.success?, out
    assert_path_exists File.join(@root, "pages/readme.md")
    refute_path_exists File.join(@root, "pages/README-2.md")
  end

  test "the export's packing list is not taken for a readme this repository authors" do
    checkout(kind: "project", upstream: ["system/readme.md:readme.md"])
    project_export
    write(File.join(@root, "system/readme.md"), "# board-ds\n")
    write(File.join(@export, "_runtime/open-from-disk.js"), "")
    write(File.join(@export, "README.md"), "# board-ds — entire project\n")

    status, out = sync

    refute status.success?
    assert_includes out, "the export is missing readme.md"
    refute_path_exists File.join(@root, "pages/surface.html")
  end

  test "a project mirror is followed by the page check without screenshots, and a breach does not undo it" do
    checkout(kind: "project")
    project_export
    File.write(File.join(@root, "bin/shots"), "#!/bin/sh\necho \"$@\" > \"$(dirname \"$0\")/../shot\"\nexit 1\n")
    File.chmod(0o755, File.join(@root, "bin/shots"))

    status, out = sync

    assert status.success?, out
    assert_equal "--check\n", File.read(File.join(@root, "shot"))
    assert_path_exists File.join(@root, "pages/surface.html")
  end

  test "a design-system export is mirrored into system" do
    checkout(kind: "system")
    system_export

    status, out = sync

    assert status.success?, out
    assert_path_exists File.join(@root, "system/components/button.css")
  end

  # templates/ holds the starter layouts a Design System offers the projects that use it: it is
  # part of the system, never one application's pages.
  test "a design system export carrying templates/ is mirrored into system/" do
    checkout(kind: "system")
    system_export
    write(File.join(@export, "templates/app.html"), "<main></main>")

    status, out = sync

    assert status.success?, out
    assert_path_exists File.join(@root, "system/templates/app.html")
    refute_path_exists File.join(@root, "pages")
  end

  test "a design system export is refused by a project repository" do
    checkout(kind: "project")
    system_export

    status, out = sync

    refute status.success?
    assert_includes out, "system export"
    refute_path_exists File.join(@root, "pages")
  end

  test "a project export is refused by a design system repository" do
    checkout(kind: "system")
    project_export

    status, out = sync

    refute status.success?
    assert_includes out, "project export"
    refute_path_exists File.join(@root, "system")
  end

  test "an export with no copy of a design system is refused and nothing is mirrored" do
    checkout(kind: "project")
    project_export
    FileUtils.rm(File.join(@export, "ds/shared/components/bundle.js"))

    status, out = sync

    refute status.success?
    assert_includes out, "_ds_manifest.json"
    refute_path_exists File.join(@root, "pages")
  end

  # A web export carries its root stylesheet; a terminal export carries none, so the list is the
  # repository's, and an empty one refuses nothing.
  test "an export missing a root file the repository requires is refused" do
    checkout(kind: "project", required: ["styles.css"])
    project_export

    status, out = sync

    refute status.success?
    assert_includes out, "styles.css"
    refute_path_exists File.join(@root, "pages")
  end

  # A request written into the export reaches no brief, and the next export can delete it unseen.
  test "an export carrying a note beside its pages is refused, and nothing is mirrored" do
    checkout(kind: "project")
    project_export
    File.write(File.join(@export, "promote-table-loading.md"), "# Promote the loading rows\n")
    write(File.join(@export, "notes/plan.md"), "")

    status, out = sync

    refute status.success?
    assert_includes out, "promote-table-loading.md"
    assert_includes out, "notes/plan.md"
    assert_includes out, "open brief"
    assert_includes out, "PROJECT_FILES", "a file the project keeps on purpose has a remedy besides deletion"
    refute_path_exists File.join(@root, "pages")
  end

  test "a note is refused whatever its Markdown extension is spelled" do
    checkout(kind: "project")
    project_export
    write(File.join(@export, "home/PLAN.MD"), "")
    write(File.join(@export, "home/plan.markdown"), "")

    status, out = sync

    refute status.success?
    assert_includes out, "home/PLAN.MD"
    assert_includes out, "home/plan.markdown"
    refute_path_exists File.join(@root, "pages")
  end

  test "the project's own readme, AGENTS and CLAUDE files are mirrored" do
    checkout(kind: "project")
    project_export
    %w[readme.md AGENTS.md CLAUDE.md].each { |file| File.write(File.join(@export, file), "") }

    status, out = sync

    assert status.success?, out
    %w[readme.md AGENTS.md CLAUDE.md].each { |file| assert_path_exists File.join(@root, "pages", file) }
  end

  test "the project's own files are recognised whatever their case" do
    checkout(kind: "project")
    project_export
    File.write(File.join(@export, "README.md"), "")

    status, out = sync

    assert status.success?, out
    assert_path_exists File.join(@root, "pages/README.md")
  end

  test "a note inside the design-system snapshot is mirrored" do
    checkout(kind: "project")
    project_export
    write(File.join(@export, "ds/shared/components/tables/Table.prompt.md"), "")

    status, out = sync

    assert status.success?, out
    assert_path_exists File.join(@root, "pages/ds/shared/components/tables/Table.prompt.md")
  end

  # A design system's export documents each component in Markdown of its own, wherever it sits.
  test "a pattern in the project's own files reaches every folder" do
    checkout(kind: "system", project_files: ["readme.md", "*.prompt.md"])
    system_export
    write(File.join(@export, "components/buttons/Button.prompt.md"), "")

    status, out = sync

    assert status.success?, out
    assert_path_exists File.join(@root, "system/components/buttons/Button.prompt.md")
  end

  test "a note in a folder the mirror never copies is not judged" do
    checkout(kind: "project")
    project_export
    FileUtils.mkdir_p(File.join(@export, "scraps"))
    File.write(File.join(@export, "scraps/idea.md"), "")

    status, out = sync

    assert status.success?, out
    assert_path_exists File.join(@root, "pages/surface.html")
  end

  test "authoring screenshots in an export are never mirrored" do
    checkout(kind: "project")
    project_export
    FileUtils.mkdir_p(File.join(@export, "screenshots"))
    File.write(File.join(@export, "screenshots/list.txt"), "")
    File.write(File.join(@export, "draft.png"), "")

    status, out = sync

    assert status.success?, out
    assert_path_exists File.join(@root, "pages/surface.html")
    assert_empty Dir.glob("{screenshots,*.png}", base: File.join(@root, "pages"))
  end

  test "a photograph a page draws is mirrored with it" do
    checkout(kind: "project")
    project_export
    write(File.join(@export, "assets/photo.jpg"), "")
    File.write(File.join(@export, "surface.html"), %(<main><img src="assets/photo.jpg"></main>))

    status, out = sync

    assert status.success?, out
    assert_path_exists File.join(@root, "pages/assets/photo.jpg")
  end

  test "a PNG a page, a stylesheet or a script draws is mirrored, until none does" do
    checkout(kind: "project")
    project_export
    %w[cover tile frame].each { |name| write(File.join(@export, "assets/#{name}.png"), "") }
    write(File.join(@export, "assets/page 1.png"), "")
    File.write(File.join(@export, "surface.html"), %(<img src="assets/cover.png"><img src="assets/page%201.png">))
    File.write(File.join(@export, "app.css"), ".t{background:url(assets/tile.png)}")
    File.write(File.join(@export, "app.js"), "const F='assets/frame.png'")

    status, out = sync

    assert status.success?, out
    assert_equal ["cover.png", "frame.png", "page 1.png", "tile.png"], Dir.children(File.join(@root, "pages/assets")).sort

    File.write(File.join(@export, "surface.html"), "<main></main>")
    status, out = sync

    assert status.success?, out
    assert_equal ["frame.png", "tile.png"], Dir.children(File.join(@root, "pages/assets")).sort
  end

  test "a symlinked snapshot is replaced by the export's own" do
    checkout(kind: "project")
    project_export
    elsewhere = File.join(@root, "elsewhere")
    FileUtils.mkdir_p(elsewhere)
    File.write(File.join(elsewhere, "local.css"), "")
    FileUtils.mkdir_p(File.join(@root, "pages/ds"))
    File.symlink(elsewhere, File.join(@root, "pages/ds/shared"))

    status, out = sync

    assert status.success?, out
    refute File.symlink?(File.join(@root, "pages/ds/shared"))
    assert_path_exists File.join(@root, "pages/ds/shared/components/bundle.js")
    assert_path_exists File.join(elsewhere, "local.css"), "the checkout the link pointed at is left alone"
  end

  test "an export that disagrees with a file authored here is refused" do
    checkout(kind: "system", upstream: ["system/tokens/colors.css:tokens/colors.css"])
    system_export
    write(File.join(@root, "system/tokens/colors.css"), "--accent: blue;")
    File.write(File.join(@export, "tokens/colors.css"), "--accent: red;")

    status, out = sync

    refute status.success?
    assert_includes out, "tokens/colors.css"
    assert_equal "--accent: blue;", File.read(File.join(@root, "system/tokens/colors.css"))
  end

  # A product repository mirrors into pages/ and authors its palette under system/: the guard reads
  # the authored file where it lives, not under the export folder.
  test "an authored palette outside the export folder is compared with the export's copy" do
    checkout(kind: "project", upstream: ["system/tokens/colors.css:ds/shared/tokens/colors.css"])
    project_export
    write(File.join(@root, "system/tokens/colors.css"), "--accent: blue;")
    write(File.join(@export, "ds/shared/tokens/colors.css"), "--accent: blue;")

    status, out = sync

    assert status.success?, out
    assert_path_exists File.join(@root, "pages/surface.html")

    FileUtils.rm_rf(File.join(@root, "pages"))
    File.write(File.join(@export, "ds/shared/tokens/colors.css"), "--accent: red;")

    status, out = sync

    refute status.success?
    assert_includes out, "ds/shared/tokens/colors.css"
    refute_path_exists File.join(@root, "pages")
  end

  test "an authored file missing on either side is named as missing" do
    checkout(kind: "system", upstream: ["system/tokens/colors.css:tokens/colors.css"])
    system_export

    status, out = sync

    refute status.success?
    assert_includes out, "system/tokens/colors.css is missing from this repository"
    refute_path_exists File.join(@root, "system/components")

    write(File.join(@root, "system/tokens/colors.css"), "--accent: blue;")
    FileUtils.rm(File.join(@export, "tokens/colors.css"))

    status, out = sync

    refute status.success?
    assert_includes out, "the export is missing tokens/colors.css"
    refute_path_exists File.join(@root, "system/components")
  end

  test "an upstream entry that does not name its path in the export is refused" do
    checkout(kind: "system", upstream: ["tokens/colors.css"])
    system_export

    status, out = sync

    refute status.success?
    assert_includes out, "<path in this repository>:<path in the export>"
    refute_path_exists File.join(@root, "system/components")
  end

  private

  def checkout(kind:, upstream: [], required: [], project_files: nil)
    @root = Dir.mktmpdir("design-repo-sync")
    FileUtils.mkdir_p(File.join(@root, "bin"))
    script = File.read(SCRIPT)
      .sub(/^KIND=".*"$/, %(KIND="#{kind}"))
      .sub(/^NAME=".*"$/, %(NAME="board-ds"))
      .sub(/^UPSTREAM=\(.*\)$/, "UPSTREAM=(#{upstream.map { |entry| %("#{entry}") }.join(' ')})")
      .sub(/^REQUIRED_ROOT_FILES=\(.*\)$/, "REQUIRED_ROOT_FILES=(#{required.join(' ')})")
    script = script.sub(/^PROJECT_FILES=\(.*\)$/, "PROJECT_FILES=(#{project_files.map { |p| %('#{p}') }.join(' ')})") if project_files
    File.write(File.join(@root, "bin/sync"), script)
    File.chmod(0o755, File.join(@root, "bin/sync"))
    @export = File.join(@root, "export")
  end

  def project_export
    write(File.join(@export, "ds/shared/components/bundle.js"), "{}")
    write(File.join(@export, "surface.html"), "<main></main>")
  end

  def system_export
    write(File.join(@export, "_ds_manifest.json"), "{}")
    write(File.join(@export, "components/button.css"), ".btn{}")
    write(File.join(@export, "components/bundle.js"), "")
    write(File.join(@export, "tokens/colors.css"), "--accent: blue;")
  end

  def write(path, body)
    FileUtils.mkdir_p(File.dirname(path))
    File.write(path, body)
  end

  # A home directory whose Downloads holds each named zip, packed from the folder beside its name.
  def downloads(zips)
    home = File.join(@root, "home")
    FileUtils.mkdir_p(File.join(home, "Downloads"))
    zips.each do |name, folder|
      _, status = Open3.capture2e("zip", "-q", "-r", File.join(home, "Downloads", name), ".", chdir: folder)
      raise "could not pack #{name}" unless status.success?
    end
    home
  end

  def sync(source: @export, home: Dir.home)
    out, err, status = Open3.capture3({ "HOME" => home }, File.join(@root, "bin/sync"), *source)
    [status, out + err]
  end
end
