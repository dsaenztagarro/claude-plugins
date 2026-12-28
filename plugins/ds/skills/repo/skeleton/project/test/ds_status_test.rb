# frozen_string_literal: true

require "minitest/autorun"
require "fileutils"
require "json"
require "open3"
require "tmpdir"

# How bin/ds-status tells whether this project's copy of the shared design system is current.
#
# A project's copy of the shared system, in ds/<id>/, holds the same stylesheets and bundle the
# system's repository does. The copy is frozen when it is made, so a token or component that lands
# in the shared system reaches a project only when the project refreshes its copy; until then a
# stand-in it retires must stay. Each test runs the script against throwaway systems.
class DsStatusTest < Minitest::Test
  SCRIPT = File.expand_path("../bin/ds-status", __dir__)

  def teardown
    FileUtils.rm_rf(@dir) if @dir
  end

  def test_a_copy_listing_everything_the_shared_system_lists_is_current
    systems(copy: { tokens: { "--surface" => "#fff" }, components: ["Button"] },
            shared: { tokens: { "--surface" => "#fff" }, components: ["Button"] })

    out, status = run_script

    assert status.success?
    assert_match(/\Acurrent/, out)
  end

  def test_a_token_the_copy_lacks_makes_it_stale
    systems(copy: { tokens: { "--surface" => "#fff" }, components: [] },
            shared: { tokens: { "--surface" => "#fff", "--surface-readonly" => "#FBFCFD" }, components: [] })

    out, status = run_script

    refute status.success?
    assert_match(/^  token +--surface-readonly$/, out)
  end

  def test_a_component_the_copy_lacks_makes_it_stale
    systems(copy: { tokens: {}, components: ["Button"] },
            shared: { tokens: {}, components: ["Button", "AppShell"] })

    out, status = run_script

    refute status.success?
    assert_match(/^  component +AppShell$/, out)
  end

  def test_a_token_whose_value_moved_makes_it_stale
    systems(copy: { tokens: { "--accent" => "#3B40CC" }, components: [] },
            shared: { tokens: { "--accent" => "#2F33A8" }, components: [] })

    out, status = run_script

    refute status.success?
    assert_match(/--accent  #3B40CC -> #2F33A8/, out)
  end

  def test_a_copy_from_before_the_format_is_read_from_its_manifest
    systems(copy: { tokens: {}, components: [] },
            shared: { tokens: { "--surface" => "#fff" }, components: ["Button"] })
    FileUtils.rm_rf(File.join(@dir, "repo/pages/ds"))
    write_manifest(File.join(@dir, "repo/pages/_ds/shared-1234/_ds_manifest.json"),
                   tokens: { "--surface" => "#fff" }, components: ["Button"])

    out, status = run_script

    assert status.success?, out
  end

  # Nothing rewrites the manifest a system keeps from before the format, so it lists less than the system carries.
  def test_a_manifest_left_beside_the_bundle_is_not_read
    systems(copy: { tokens: {}, components: ["Button"] },
            shared: { tokens: {}, components: ["Button", "AppShell"] })
    write_manifest(File.join(@dir, "shared/system/_ds_manifest.json"), tokens: {}, components: ["Button"])

    out, status = run_script

    refute status.success?
    assert_match(/^  component +AppShell$/, out)
  end

  private

  def systems(copy:, shared:)
    @dir = Dir.mktmpdir("ds-status")
    write_system(File.join(@dir, "repo/pages/ds/shared-1234"), **copy)
    write_system(File.join(@dir, "shared/system"), **shared)
    FileUtils.mkdir_p(File.join(@dir, "repo/bin"))
    FileUtils.cp(SCRIPT, File.join(@dir, "repo/bin/ds-status"))
  end

  # The tokens are split over the two stylesheets a system declares them in.
  def write_system(dir, tokens:, components:)
    FileUtils.mkdir_p(File.join(dir, "components"))
    css = tokens.map { |name, value| "  #{name}: #{value};\n" }
    File.write(File.join(dir, "tokens.css"), "/* --not-a-token: 1; */\n:root {\n#{css.first}}\n")
    File.write(File.join(dir, "components/bundle.css"), ":root {\n#{css.drop(1).join}}\n")
    header = JSON.generate("format" => 4, "components" => components.map { |name| { "name" => name } })
    File.write(File.join(dir, "components/bundle.js"), "/* @ds-bundle: #{header} */\n")
  end

  def write_manifest(path, tokens:, components:)
    FileUtils.mkdir_p(File.dirname(path))
    File.write(path, JSON.generate(
      "tokens" => tokens.map { |name, value| { "name" => name, "value" => value } },
      "components" => components.map { |name| { "name" => name } }
    ))
  end

  def run_script
    out, _err, status = Open3.capture3("ruby", File.join(@dir, "repo/bin/ds-status"), File.join(@dir, "shared"))
    [out, status]
  end
end
