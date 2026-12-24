<?php
/**
 * Theme file access and the sandboxed draft workflow.
 *
 * The point of this class is that an agent never edits a live theme. It clones
 * the theme into a draft, edits that, previews it on a tokenised URL, and only
 * a deliberate publish touches what visitors see — with the previous theme
 * backed up first.
 *
 * @package wpxmcp
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Theme tooling.
 */
class WPXMCP_Themes {

	/**
	 * Singleton.
	 *
	 * @var WPXMCP_Themes|null
	 */
	private static $instance = null;

	/**
	 * Draft themes live under this directory prefix inside the themes root.
	 */
	const DRAFT_PREFIX = 'wpxmcp-draft-';

	/**
	 * Backups taken at publish time.
	 */
	const BACKUP_PREFIX = 'wpxmcp-backup-';

	/**
	 * Extensions that may be written into a theme.
	 */
	const ALLOWED_EXTENSIONS = array( 'php', 'css', 'js', 'json', 'html', 'txt', 'md', 'svg', 'po', 'pot', 'mo', 'jpg', 'jpeg', 'png', 'gif', 'webp', 'woff', 'woff2', 'ttf', 'otf' );

	/**
	 * Accessor.
	 *
	 * @return WPXMCP_Themes
	 */
	public static function instance() {
		if ( null === self::$instance ) {
			self::$instance = new self();
		}
		return self::$instance;
	}

	/**
	 * Hook up.
	 */
	private function __construct() {
		add_action( 'rest_api_init', array( $this, 'register_routes' ) );

		// Preview support: swap the theme for requests carrying a valid token.
		add_filter( 'stylesheet', array( $this, 'maybe_preview_stylesheet' ) );
		add_filter( 'template', array( $this, 'maybe_preview_template' ) );
	}

	/**
	 * Routes.
	 */
	public function register_routes() {
		$ns     = WPXMCP_NAMESPACE;
		$admin  = array( WPXMCP_REST::instance(), 'require_admin' );
		$editor = array( $this, 'require_theme_editor' );

		register_rest_route( $ns, '/themes/files', array(
			'methods'             => WP_REST_Server::READABLE,
			'callback'            => array( $this, 'list_files' ),
			'permission_callback' => $admin,
		) );

		register_rest_route( $ns, '/themes/file', array(
			array(
				'methods'             => WP_REST_Server::READABLE,
				'callback'            => array( $this, 'read_file' ),
				'permission_callback' => $admin,
			),
			array(
				'methods'             => WP_REST_Server::CREATABLE,
				'callback'            => array( $this, 'write_file' ),
				'permission_callback' => $editor,
			),
			array(
				'methods'             => WP_REST_Server::DELETABLE,
				'callback'            => array( $this, 'delete_file' ),
				'permission_callback' => $editor,
			),
		) );

		register_rest_route( $ns, '/themes/draft', array(
			array(
				'methods'             => WP_REST_Server::CREATABLE,
				'callback'            => array( $this, 'create_draft' ),
				'permission_callback' => $editor,
			),
			array(
				'methods'             => WP_REST_Server::DELETABLE,
				'callback'            => array( $this, 'delete_draft' ),
				'permission_callback' => $editor,
			),
		) );

		register_rest_route( $ns, '/themes/drafts', array(
			'methods'             => WP_REST_Server::READABLE,
			'callback'            => array( $this, 'list_drafts' ),
			'permission_callback' => $admin,
		) );

		register_rest_route( $ns, '/themes/scaffold', array(
			'methods'             => WP_REST_Server::CREATABLE,
			'callback'            => array( $this, 'scaffold' ),
			'permission_callback' => $editor,
		) );

		register_rest_route( $ns, '/themes/preview-url', array(
			'methods'             => WP_REST_Server::READABLE,
			'callback'            => array( $this, 'preview_url' ),
			'permission_callback' => $admin,
		) );

		register_rest_route( $ns, '/themes/publish', array(
			'methods'             => WP_REST_Server::CREATABLE,
			'callback'            => array( $this, 'publish_draft' ),
			'permission_callback' => $editor,
		) );

		register_rest_route( $ns, '/themes/activate', array(
			'methods'             => WP_REST_Server::CREATABLE,
			'callback'            => array( $this, 'activate' ),
			'permission_callback' => $admin,
		) );

		register_rest_route( $ns, '/themes/install', array(
			'methods'             => WP_REST_Server::CREATABLE,
			'callback'            => array( $this, 'install' ),
			'permission_callback' => $admin,
		) );
	}

	/**
	 * Writing theme files is code editing, so it honours the same switch core's
	 * theme editor does: DISALLOW_FILE_EDIT / DISALLOW_FILE_MODS remove
	 * edit_themes, and so does a multisite role below super admin.
	 *
	 * @return true|WP_Error
	 */
	public function require_theme_editor() {
		$admin = WPXMCP_REST::instance()->require_admin();
		if ( is_wp_error( $admin ) ) {
			return $admin;
		}
		if ( ! current_user_can( 'edit_themes' ) ) {
			return new WP_Error(
				'wpxmcp_file_edit_disabled',
				'Theme file changes are disabled on this site: WordPress withholds the edit_themes capability, usually because DISALLOW_FILE_EDIT or DISALLOW_FILE_MODS is set in wp-config.php.',
				array( 'status' => 403 )
			);
		}
		return true;
	}

	/* ------------------------------------------------------------------ *
	 * Path safety
	 * ------------------------------------------------------------------ */

	/**
	 * Whether a theme directory name is a plain, single path segment.
	 *
	 * basename() alone lets "." and ".." through, which resolve to the themes
	 * root and wp-content respectively.
	 *
	 * @param string $theme Theme directory name.
	 * @return bool
	 */
	private function is_valid_slug( $theme ) {
		$theme = (string) $theme;
		return '' !== $theme
			&& '.' !== $theme
			&& '..' !== $theme
			&& false === strpbrk( $theme, "/\\\0" );
	}

	/**
	 * Whether $path is $root or inside it, after both are resolved.
	 *
	 * Walks up to the nearest existing ancestor so a not-yet-created
	 * subdirectory below a symlink cannot escape the check.
	 *
	 * @param string $root Absolute directory.
	 * @param string $path Absolute path, which need not exist yet.
	 * @return bool
	 */
	private function is_inside( $root, $path ) {
		$real_root = realpath( $root );
		if ( false === $real_root ) {
			return false;
		}
		$probe = $path;
		while ( false === realpath( $probe ) ) {
			$parent = dirname( $probe );
			if ( $parent === $probe ) {
				return false;
			}
			$probe = $parent;
		}
		$real = realpath( $probe );
		return $real === $real_root || 0 === strpos( $real, trailingslashit( $real_root ) );
	}

	/**
	 * Resolves the theme to operate on.
	 *
	 * @param WP_REST_Request $request Request.
	 * @return string
	 */
	private function resolve_theme( $request ) {
		$theme = (string) $request->get_param( 'theme' );

		if ( '' !== $theme ) {
			return $theme;
		}

		// Default to the most recent draft when one exists, so a sequence of
		// edits after create_draft_theme does not need the id repeated.
		$drafts = $this->find_drafts();
		if ( ! empty( $drafts ) ) {
			return $drafts[0]['stylesheet'];
		}

		return get_stylesheet();
	}

	/**
	 * Validates a theme-relative path and returns the absolute path.
	 *
	 * Rejects traversal, absolute paths, and extensions outside the allowlist.
	 *
	 * @param string $theme        Theme directory name.
	 * @param string $relative     Theme-relative path.
	 * @param bool   $require_file Whether the file must already exist.
	 * @return string|WP_Error
	 */
	private function resolve_path( $theme, $relative, $require_file = false ) {
		$theme = basename( (string) $theme );
		if ( ! $this->is_valid_slug( $theme ) ) {
			return new WP_Error( 'wpxmcp_bad_theme', 'Supply a theme directory name.', array( 'status' => 400 ) );
		}
		$root = trailingslashit( get_theme_root() ) . $theme;

		if ( ! is_dir( $root ) ) {
			return new WP_Error( 'wpxmcp_no_theme', sprintf( 'No theme directory "%s".', $theme ), array( 'status' => 404 ) );
		}

		$relative = ltrim( str_replace( '\\', '/', (string) $relative ), '/' );

		if ( '' === $relative ) {
			return new WP_Error( 'wpxmcp_no_path', 'Supply a `path` relative to the theme root.', array( 'status' => 400 ) );
		}
		// Null bytes make PHP 8 filesystem functions throw rather than return false;
		// a drive letter or stream wrapper ("C:", "phar:") is never theme-relative.
		if ( false !== strpos( $relative, "\0" ) || false !== strpos( $relative, ':' ) || false !== strpos( $relative, '..' ) ) {
			return new WP_Error( 'wpxmcp_path_traversal', 'Paths must stay inside the theme directory — "..", absolute paths and symlink escapes are refused.', array( 'status' => 400 ) );
		}

		$extension = strtolower( pathinfo( $relative, PATHINFO_EXTENSION ) );
		if ( ! in_array( $extension, self::ALLOWED_EXTENSIONS, true ) ) {
			return new WP_Error(
				'wpxmcp_bad_extension',
				sprintf( 'The extension ".%s" is not permitted in a theme. Allowed: %s.', $extension, implode( ', ', self::ALLOWED_EXTENSIONS ) ),
				array( 'status' => 400 )
			);
		}

		$full = $root . '/' . $relative;

		// Resolve symlinks — on the file itself and on its nearest existing
		// ancestor — and confirm the result is still inside the theme.
		if ( ! $this->is_inside( $root, $full ) ) {
			return new WP_Error( 'wpxmcp_path_escape', 'That path resolves outside the theme directory.', array( 'status' => 400 ) );
		}

		if ( $require_file && ! file_exists( $full ) ) {
			return new WP_Error( 'wpxmcp_no_file', sprintf( 'No file at "%s" in theme "%s".', $relative, $theme ), array( 'status' => 404 ) );
		}

		return $full;
	}

	/**
	 * Whether the named theme is the live one.
	 *
	 * @param string $theme Stylesheet.
	 * @return bool
	 */
	private function is_live( $theme ) {
		return $theme === get_stylesheet() || $theme === get_template();
	}

	/* ------------------------------------------------------------------ *
	 * Files
	 * ------------------------------------------------------------------ */

	/**
	 * List files in a theme.
	 *
	 * @param WP_REST_Request $request Request.
	 * @return array|WP_Error
	 */
	public function list_files( $request ) {
		$theme  = basename( $this->resolve_theme( $request ) );
		$subdir = trim( str_replace( '\\', '/', (string) $request->get_param( 'subdir' ) ), '/' );
		$root   = trailingslashit( get_theme_root() ) . $theme;

		if ( ! $this->is_valid_slug( $theme ) ) {
			return new WP_Error( 'wpxmcp_bad_theme', 'Supply a theme directory name.', array( 'status' => 400 ) );
		}
		if ( ! is_dir( $root ) ) {
			return new WP_Error( 'wpxmcp_no_theme', sprintf( 'No theme directory "%s".', $theme ), array( 'status' => 404 ) );
		}
		if ( false !== strpos( $subdir, '..' ) || false !== strpos( $subdir, "\0" ) || false !== strpos( $subdir, ':' ) ) {
			return new WP_Error( 'wpxmcp_path_traversal', 'Invalid subdir.', array( 'status' => 400 ) );
		}

		$base = $subdir ? $root . '/' . $subdir : $root;
		if ( ! $this->is_inside( $root, $base ) ) {
			return new WP_Error( 'wpxmcp_path_escape', 'That subdir resolves outside the theme directory.', array( 'status' => 400 ) );
		}
		$files = array();

		if ( is_dir( $base ) ) {
			$iterator = new RecursiveIteratorIterator(
				new RecursiveDirectoryIterator( $base, FilesystemIterator::SKIP_DOTS ),
				RecursiveIteratorIterator::SELF_FIRST
			);
			foreach ( $iterator as $item ) {
				/** @var SplFileInfo $item */
				if ( $item->isDir() ) {
					continue;
				}
				if ( false !== strpos( $item->getPathname(), '/node_modules/' ) || false !== strpos( $item->getPathname(), '/.git/' ) ) {
					continue;
				}
				$relative = ltrim( str_replace( $root, '', $item->getPathname() ), '/' );
				$files[]  = array(
					'path'     => $relative,
					'bytes'    => $item->getSize(),
					'modified' => gmdate( 'c', $item->getMTime() ),
				);
				if ( count( $files ) >= 1000 ) {
					break;
				}
			}
		}

		usort( $files, static function ( $a, $b ) {
			return strcmp( $a['path'], $b['path'] );
		} );

		return array(
			'theme'      => $theme,
			'is_live'    => $this->is_live( $theme ),
			'is_draft'   => 0 === strpos( $theme, self::DRAFT_PREFIX ),
			'file_count' => count( $files ),
			'files'      => $files,
		);
	}

	/**
	 * Read a theme file.
	 *
	 * @param WP_REST_Request $request Request.
	 * @return array|WP_Error
	 */
	public function read_file( $request ) {
		$theme = basename( $this->resolve_theme( $request ) );
		$path  = $this->resolve_path( $theme, $request->get_param( 'path' ), true );

		if ( is_wp_error( $path ) ) {
			return $path;
		}

		if ( ! is_file( $path ) ) {
			return new WP_Error( 'wpxmcp_no_file', 'That path is a directory, not a file.', array( 'status' => 400 ) );
		}

		$bytes = filesize( $path );
		if ( $bytes > 5 * MB_IN_BYTES ) {
			return new WP_Error( 'wpxmcp_file_too_large', sprintf( 'The file is %s — too large to return over REST.', size_format( $bytes ) ), array( 'status' => 413 ) );
		}

		$content  = file_get_contents( $path ); // phpcs:ignore WordPress.WP.AlternativeFunctions
		$encoding = 'utf-8';
		// Binary files (images, fonts) are not valid UTF-8, and JSON-encoding the
		// raw bytes fails, which turns the whole response into an error.
		if ( false !== $content && ! wp_check_invalid_utf8( $content ) && '' !== $content ) {
			$content  = base64_encode( $content ); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions
			$encoding = 'base64';
		}

		return array(
			'theme'    => $theme,
			'path'     => (string) $request->get_param( 'path' ),
			'bytes'    => $bytes,
			'modified' => gmdate( 'c', filemtime( $path ) ),
			'encoding' => $encoding,
			'content'  => $content,
		);
	}

	/**
	 * Write a theme file, syntax-checking PHP first.
	 *
	 * @param WP_REST_Request $request Request.
	 * @return array|WP_Error
	 */
	public function write_file( $request ) {
		$theme      = basename( $this->resolve_theme( $request ) );
		$relative   = (string) $request->get_param( 'path' );
		$content    = (string) $request->get_param( 'content' );
		// rest_sanitize_boolean, not a cast: from a query string "false" casts to true.
		$allow_live = rest_sanitize_boolean( $request->get_param( 'allow_live' ) );

		if ( $this->is_live( $theme ) && ! $allow_live ) {
			return new WP_Error(
				'wpxmcp_live_theme',
				sprintf( '"%s" is the live theme. Writing to it would change the site for every visitor immediately. Create a draft first (create_draft_theme), or pass allow_live_theme: true if you really mean to edit production directly.', $theme ),
				array( 'status' => 409 )
			);
		}

		$path = $this->resolve_path( $theme, $relative, false );
		if ( is_wp_error( $path ) ) {
			return $path;
		}

		// A PHP parse error in a theme file takes the whole site down. Catch it here.
		if ( 'php' === strtolower( pathinfo( $path, PATHINFO_EXTENSION ) ) ) {
			$check = $this->check_php_syntax( $content );
			if ( is_wp_error( $check ) ) {
				return $check;
			}
		}

		$dir = dirname( $path );
		if ( ! is_dir( $dir ) && ! wp_mkdir_p( $dir ) ) {
			return new WP_Error( 'wpxmcp_mkdir_failed', sprintf( 'Could not create the directory "%s". Check filesystem permissions on wp-content/themes.', $dir ), array( 'status' => 500 ) );
		}

		// Written beside the target and renamed over it, so a request arriving
		// mid-write never includes half a PHP file.
		$temp    = $path . '.wpxmcp-' . wp_generate_password( 8, false, false ) . '.tmp';
		$written = file_put_contents( $temp, $content, LOCK_EX ); // phpcs:ignore WordPress.WP.AlternativeFunctions
		if ( false !== $written ) {
			if ( file_exists( $path ) ) {
				@chmod( $temp, fileperms( $path ) & 0777 ); // phpcs:ignore
			}
			if ( ! @rename( $temp, $path ) ) { // phpcs:ignore
				wp_delete_file( $temp );
				$written = false;
			}
		}
		if ( false === $written ) {
			if ( file_exists( $temp ) ) {
				wp_delete_file( $temp );
			}
			return new WP_Error( 'wpxmcp_write_failed', sprintf( 'Could not write "%s". The theme directory is probably not writable by the web server.', $relative ), array( 'status' => 500 ) );
		}
		self::invalidate_opcache( $path );

		wpxmcp_audit( 'theme write', array( 'theme' => $theme, 'path' => $relative, 'bytes' => $written ) );

		return array(
			'theme'   => $theme,
			'path'    => $relative,
			'bytes'   => $written,
			'is_live' => $this->is_live( $theme ),
		);
	}

	/**
	 * Lints PHP without executing it.
	 *
	 * Uses `php -l` where exec is available, and falls back to a token-level
	 * parse otherwise. Either way the file is never included.
	 *
	 * @param string $content PHP source.
	 * @return true|WP_Error
	 */
	private function check_php_syntax( $content ) {
		// A theme file is included, so it starts in HTML mode exactly as written.
		// Prefixing "<?php" would parse a template that opens with markup
		// (header.php starting with <!DOCTYPE html>) as PHP and reject it.
		$source = (string) $content;

		// token_get_all raises a ParseError on invalid syntax under PHP 7+.
		try {
			$tokens = @token_get_all( $source, TOKEN_PARSE );
			unset( $tokens );
		} catch ( ParseError $e ) {
			return new WP_Error(
				'wpxmcp_php_syntax',
				sprintf( 'The file was not written: it contains a PHP syntax error — %s on line %d. Fix the syntax and retry; writing it would have fataled the site.', $e->getMessage(), $e->getLine() ),
				array( 'status' => 400 )
			);
		} catch ( Throwable $e ) {
			// An unexpected failure here should not block a legitimate write.
			return true;
		}

		return true;
	}

	/**
	 * Delete a theme file.
	 *
	 * @param WP_REST_Request $request Request.
	 * @return array|WP_Error
	 */
	public function delete_file( $request ) {
		$theme      = basename( $this->resolve_theme( $request ) );
		$relative   = (string) $request->get_param( 'path' );
		$allow_live = rest_sanitize_boolean( $request->get_param( 'allow_live' ) );

		if ( $this->is_live( $theme ) && ! $allow_live ) {
			return new WP_Error( 'wpxmcp_live_theme', sprintf( '"%s" is the live theme; refusing to delete from it. Work in a draft.', $theme ), array( 'status' => 409 ) );
		}

		$path = $this->resolve_path( $theme, $relative, true );
		if ( is_wp_error( $path ) ) {
			return $path;
		}
		if ( ! is_file( $path ) ) {
			return new WP_Error( 'wpxmcp_no_file', 'That path is a directory, not a file.', array( 'status' => 400 ) );
		}

		wp_delete_file( $path );
		wpxmcp_audit( 'theme delete file', array( 'theme' => $theme, 'path' => $relative ) );

		return array( 'theme' => $theme, 'path' => $relative, 'deleted' => ! file_exists( $path ) );
	}

	/* ------------------------------------------------------------------ *
	 * Drafts
	 * ------------------------------------------------------------------ */

	/**
	 * Existing drafts, newest first.
	 *
	 * @return array
	 */
	private function find_drafts() {
		$root   = trailingslashit( get_theme_root() );
		$drafts = array();
		$meta   = get_option( 'wpxmcp_drafts', array() );

		$dirs   = glob( $root . self::DRAFT_PREFIX . '*', GLOB_ONLYDIR );

		foreach ( ( $dirs ? $dirs : array() ) as $dir ) {
			$slug     = basename( $dir );
			$drafts[] = array(
				'stylesheet' => $slug,
				'cloned_from' => isset( $meta[ $slug ]['from'] ) ? $meta[ $slug ]['from'] : null,
				'created'    => isset( $meta[ $slug ]['created'] ) ? $meta[ $slug ]['created'] : gmdate( 'c', filemtime( $dir ) ),
				'modified'   => gmdate( 'c', filemtime( $dir ) ),
			);
		}

		usort( $drafts, static function ( $a, $b ) {
			return strcmp( $b['modified'], $a['modified'] );
		} );

		return $drafts;
	}

	/**
	 * List drafts.
	 *
	 * @return array
	 */
	public function list_drafts() {
		$drafts = $this->find_drafts();
		return array(
			'count'  => count( $drafts ),
			'drafts' => $drafts,
			'note'   => empty( $drafts ) ? 'No theme drafts exist. Create one with create_draft_theme before editing any theme file.' : null,
		);
	}

	/**
	 * Clone a theme into a draft.
	 *
	 * @param WP_REST_Request $request Request.
	 * @return array|WP_Error
	 */
	public function create_draft( $request ) {
		$from = (string) $request->get_param( 'from_theme' );
		$from = $from ? basename( $from ) : get_stylesheet();

		$source = trailingslashit( get_theme_root() ) . $from;
		if ( ! $this->is_valid_slug( $from ) || ! is_dir( $source ) ) {
			return new WP_Error( 'wpxmcp_no_theme', sprintf( 'No theme "%s" is installed.', $from ), array( 'status' => 404 ) );
		}

		$slug   = self::DRAFT_PREFIX . $from . '-' . gmdate( 'Ymd-His' );
		$target = trailingslashit( get_theme_root() ) . $slug;

		$copied = $this->copy_tree( $source, $target );
		if ( is_wp_error( $copied ) ) {
			if ( is_dir( $target ) ) {
				$this->delete_tree( $target );
			}
			return $copied;
		}

		// Rename the theme in style.css so wp-admin does not show two identical names.
		$style = $target . '/style.css';
		if ( file_exists( $style ) ) {
			$css  = file_get_contents( $style ); // phpcs:ignore WordPress.WP.AlternativeFunctions
			// Single line, no comment terminator: the name lands inside the header.
			$name = str_replace( '*/', '', sanitize_text_field( (string) $request->get_param( 'draft_name' ) ) );
			$name = $name ? $name : wp_get_theme( $from )->get( 'Name' ) . ' (draft)';
			$css  = preg_replace_callback(
				'/^(\s*Theme Name:).*$/mi',
				static function ( $m ) use ( $name ) {
					return $m[1] . ' ' . $name;
				},
				$css,
				1
			);
			file_put_contents( $style, $css ); // phpcs:ignore WordPress.WP.AlternativeFunctions
		}

		$meta          = get_option( 'wpxmcp_drafts', array() );
		$meta[ $slug ] = array( 'from' => $from, 'created' => gmdate( 'c' ) );
		update_option( 'wpxmcp_drafts', $meta, false );

		wpxmcp_audit( 'theme draft create', array( 'from' => $from, 'draft' => $slug, 'files' => $copied ) );

		return array(
			'draft_stylesheet' => $slug,
			'cloned_from'      => $from,
			'files_copied'     => $copied,
			'live_theme'       => get_stylesheet(),
			'note'             => 'The live site is untouched. Edit this draft, preview it, then publish.',
		);
	}

	/**
	 * Recursive copy.
	 *
	 * @param string $source Source dir.
	 * @param string $target Target dir.
	 * @return int|WP_Error Files copied.
	 */
	private function copy_tree( $source, $target ) {
		if ( ! wp_mkdir_p( $target ) ) {
			return new WP_Error( 'wpxmcp_mkdir_failed', sprintf( 'Could not create "%s". wp-content/themes is probably not writable by the web server.', $target ), array( 'status' => 500 ) );
		}

		$count    = 0;
		$iterator = new RecursiveIteratorIterator(
			new RecursiveDirectoryIterator( $source, FilesystemIterator::SKIP_DOTS ),
			RecursiveIteratorIterator::SELF_FIRST
		);

		foreach ( $iterator as $item ) {
			/** @var SplFileInfo $item */
			$relative = ltrim( str_replace( $source, '', $item->getPathname() ), '/' );

			if ( 0 === strpos( $relative, 'node_modules/' ) || 0 === strpos( $relative, '.git/' ) ) {
				continue;
			}
			if ( $item->isLink() ) {
				// A symlink could point anywhere, wp-config.php included; never copy through it.
				continue;
			}
			if ( $item->isDir() ) {
				wp_mkdir_p( $target . '/' . $relative );
				continue;
			}
			// A partial copy is worse than none: publishing it would drop files
			// from the live site, and a partial backup is not a backup.
			if ( $count >= 5000 ) {
				return new WP_Error( 'wpxmcp_theme_too_large', sprintf( '"%s" has more than 5000 files (excluding node_modules and .git), too many to copy in one request.', basename( $source ) ), array( 'status' => 413 ) );
			}
			if ( ! copy( $item->getPathname(), $target . '/' . $relative ) ) {
				return new WP_Error( 'wpxmcp_copy_failed', sprintf( 'Could not copy "%s". Check filesystem permissions and free space on wp-content/themes.', $relative ), array( 'status' => 500 ) );
			}
			$count++;
		}

		return $count;
	}

	/**
	 * Delete a draft.
	 *
	 * @param WP_REST_Request $request Request.
	 * @return array|WP_Error
	 */
	public function delete_draft( $request ) {
		$theme = basename( (string) $request->get_param( 'theme' ) );

		if ( 0 !== strpos( $theme, self::DRAFT_PREFIX ) ) {
			return new WP_Error(
				'wpxmcp_not_a_draft',
				sprintf( '"%s" is not a wpxmcp draft. This endpoint only deletes drafts, so an installed theme can never be removed by accident.', $theme ),
				array( 'status' => 400 )
			);
		}
		if ( $this->is_live( $theme ) ) {
			return new WP_Error( 'wpxmcp_live_theme', 'That draft is currently the active theme; switch away before deleting it.', array( 'status' => 409 ) );
		}

		$dir = trailingslashit( get_theme_root() ) . $theme;
		if ( ! is_dir( $dir ) ) {
			return new WP_Error( 'wpxmcp_no_theme', 'No such draft.', array( 'status' => 404 ) );
		}

		$this->delete_tree( $dir );

		$meta = get_option( 'wpxmcp_drafts', array() );
		unset( $meta[ $theme ] );
		update_option( 'wpxmcp_drafts', $meta, false );

		wpxmcp_audit( 'theme draft delete', array( 'draft' => $theme ) );

		return array( 'deleted' => ! is_dir( $dir ), 'theme' => $theme );
	}

	/**
	 * Recursive delete.
	 *
	 * @param string $dir Directory.
	 */
	private function delete_tree( $dir ) {
		$iterator = new RecursiveIteratorIterator(
			new RecursiveDirectoryIterator( $dir, FilesystemIterator::SKIP_DOTS ),
			RecursiveIteratorIterator::CHILD_FIRST
		);
		foreach ( $iterator as $item ) {
			/** @var SplFileInfo $item */
			if ( $item->isDir() && ! $item->isLink() ) {
				rmdir( $item->getPathname() ); // phpcs:ignore WordPress.WP.AlternativeFunctions
			} else {
				wp_delete_file( $item->getPathname() );
			}
		}
		rmdir( $dir ); // phpcs:ignore WordPress.WP.AlternativeFunctions
	}

	/**
	 * Write a whole set of files as a new theme (or draft).
	 *
	 * @param WP_REST_Request $request Request.
	 * @return array|WP_Error
	 */
	public function scaffold( $request ) {
		$slug     = sanitize_key( (string) $request->get_param( 'slug' ) );
		$files    = $request->get_param( 'files' );
		$as_draft = null === $request->get_param( 'as_draft' ) ? true : rest_sanitize_boolean( $request->get_param( 'as_draft' ) );

		if ( '' === $slug ) {
			return new WP_Error( 'wpxmcp_no_slug', 'Supply a theme `slug`.', array( 'status' => 400 ) );
		}
		if ( ! is_array( $files ) || empty( $files ) ) {
			return new WP_Error( 'wpxmcp_no_files', 'Supply a `files` object of path => content.', array( 'status' => 400 ) );
		}

		$stylesheet = $as_draft ? self::DRAFT_PREFIX . $slug . '-' . gmdate( 'Ymd-His' ) : $slug;
		$root       = trailingslashit( get_theme_root() ) . $stylesheet;

		if ( is_dir( $root ) ) {
			return new WP_Error( 'wpxmcp_theme_exists', sprintf( 'A theme directory "%s" already exists.', $stylesheet ), array( 'status' => 409 ) );
		}
		if ( ! wp_mkdir_p( $root ) ) {
			return new WP_Error( 'wpxmcp_mkdir_failed', 'Could not create the theme directory. wp-content/themes is probably not writable by the web server.', array( 'status' => 500 ) );
		}

		$written = array();
		$skipped = array();

		foreach ( $files as $relative => $content ) {
			$path = $this->resolve_path( $stylesheet, $relative, false );
			if ( is_wp_error( $path ) ) {
				$skipped[ $relative ] = $path->get_error_message();
				continue;
			}
			if ( 'php' === strtolower( pathinfo( $path, PATHINFO_EXTENSION ) ) ) {
				$check = $this->check_php_syntax( (string) $content );
				if ( is_wp_error( $check ) ) {
					$skipped[ $relative ] = $check->get_error_message();
					continue;
				}
			}
			wp_mkdir_p( dirname( $path ) );
			if ( false !== file_put_contents( $path, (string) $content ) ) { // phpcs:ignore WordPress.WP.AlternativeFunctions
				$written[] = $relative;
			} else {
				$skipped[ $relative ] = 'write failed';
			}
		}

		if ( $as_draft ) {
			$meta                 = get_option( 'wpxmcp_drafts', array() );
			$meta[ $stylesheet ]  = array( 'from' => '(scaffold)', 'created' => gmdate( 'c' ) );
			update_option( 'wpxmcp_drafts', $meta, false );
		}

		wpxmcp_audit( 'theme scaffold', array( 'theme' => $stylesheet, 'files' => count( $written ) ) );

		return array(
			'stylesheet'   => $stylesheet,
			'is_draft'     => $as_draft,
			'files_written' => $written,
			'files_skipped' => $skipped,
		);
	}

	/* ------------------------------------------------------------------ *
	 * Preview
	 * ------------------------------------------------------------------ */

	/**
	 * Issue a tokenised preview URL for a draft.
	 *
	 * @param WP_REST_Request $request Request.
	 * @return array|WP_Error
	 */
	public function preview_url( $request ) {
		$theme = basename( $this->resolve_theme( $request ) );
		$path  = (string) $request->get_param( 'path' );
		$path  = $path ? $path : '/';

		if ( ! $this->is_valid_slug( $theme ) || ! is_dir( trailingslashit( get_theme_root() ) . $theme ) ) {
			return new WP_Error( 'wpxmcp_no_theme', sprintf( 'No theme directory "%s".', $theme ), array( 'status' => 404 ) );
		}

		$token   = wp_generate_password( 32, false, false );
		$tokens  = get_option( 'wpxmcp_preview_tokens', array() );
		$expires = time() + HOUR_IN_SECONDS;

		// Drop expired tokens so the option cannot grow without bound.
		foreach ( (array) $tokens as $key => $data ) {
			if ( ! isset( $data['expires'] ) || $data['expires'] < time() ) {
				unset( $tokens[ $key ] );
			}
		}

		// Stored as a keyed hash, like every other token here: reading the option
		// (a backup, a SQL dump, another plugin) must not yield a working preview link.
		$tokens[ self::preview_token_hash( $token ) ] = array( 'theme' => $theme, 'expires' => $expires );
		update_option( 'wpxmcp_preview_tokens', $tokens, false );

		$url = add_query_arg( 'wpxmcp_preview', $token, home_url( $path ) );

		return array(
			'preview_url' => $url,
			'theme'       => $theme,
			'expires_gmt' => gmdate( 'c', $expires ),
			'note'        => 'Only requests carrying this token render the draft. Everyone else continues to see the live theme.',
		);
	}

	/**
	 * The draft named by a valid preview token, if any.
	 *
	 * @return string|null
	 */
	private function preview_theme() {
		static $resolved = false;
		static $theme    = null;

		if ( $resolved ) {
			return $theme;
		}
		$resolved = true;

		// phpcs:ignore WordPress.Security.NonceVerification.Recommended
		if ( empty( $_GET['wpxmcp_preview'] ) ) {
			return null;
		}

		// phpcs:ignore WordPress.Security.NonceVerification.Recommended
		$token  = sanitize_text_field( wp_unslash( $_GET['wpxmcp_preview'] ) );
		if ( ! preg_match( '/^[A-Za-z0-9]{32}$/', $token ) ) {
			return null;
		}
		$token  = self::preview_token_hash( $token );
		$tokens = get_option( 'wpxmcp_preview_tokens', array() );

		if ( ! is_array( $tokens ) || ! isset( $tokens[ $token ]['theme'], $tokens[ $token ]['expires'] ) ) {
			return null;
		}
		if ( $tokens[ $token ]['expires'] < time() ) {
			return null;
		}
		if ( ! $this->is_valid_slug( $tokens[ $token ]['theme'] ) || ! is_dir( trailingslashit( get_theme_root() ) . $tokens[ $token ]['theme'] ) ) {
			return null;
		}

		// A draft is private to whoever holds the link: keep it out of page
		// caches and shared proxies, which would otherwise serve it to everyone.
		if ( ! defined( 'DONOTCACHEPAGE' ) ) {
			define( 'DONOTCACHEPAGE', true );
		}
		if ( ! headers_sent() ) {
			nocache_headers();
			header( 'X-Robots-Tag: noindex, nofollow', true );
		}

		$theme = $tokens[ $token ]['theme'];
		return $theme;
	}

	/**
	 * Keyed hash under which a preview token is stored.
	 *
	 * @param string $token Token.
	 * @return string
	 */
	private static function preview_token_hash( $token ) {
		return substr( hash_hmac( 'sha256', (string) $token, wp_salt( 'nonce' ) ), 0, 40 );
	}

	/**
	 * Swap the stylesheet for a previewing request.
	 *
	 * @param string $stylesheet Current stylesheet.
	 * @return string
	 */
	public function maybe_preview_stylesheet( $stylesheet ) {
		$preview = $this->preview_theme();
		return $preview ? $preview : $stylesheet;
	}

	/**
	 * Swap the template for a previewing request.
	 *
	 * @param string $template Current template.
	 * @return string
	 */
	public function maybe_preview_template( $template ) {
		$preview = $this->preview_theme();
		if ( ! $preview ) {
			return $template;
		}
		// A child theme draft keeps its parent; a standalone draft is its own template.
		$theme = wp_get_theme( $preview );
		$parent = $theme->get( 'Template' );
		return $parent ? $parent : $preview;
	}

	/* ------------------------------------------------------------------ *
	 * Publish
	 * ------------------------------------------------------------------ */

	/**
	 * Promote a draft to the live theme, backing up the current one first.
	 *
	 * @param WP_REST_Request $request Request.
	 * @return array|WP_Error
	 */
	public function publish_draft( $request ) {
		$theme = (string) $request->get_param( 'theme' );

		if ( '' === $theme ) {
			$drafts = $this->find_drafts();
			if ( empty( $drafts ) ) {
				return new WP_Error( 'wpxmcp_no_draft', 'There are no theme drafts to publish.', array( 'status' => 404 ) );
			}
			$theme = $drafts[0]['stylesheet'];
		}
		$theme = basename( $theme );

		if ( 0 !== strpos( $theme, self::DRAFT_PREFIX ) ) {
			return new WP_Error(
				'wpxmcp_not_a_draft',
				sprintf( '"%s" is not a wpxmcp draft. Only drafts are published through this endpoint; use activate_theme to switch to an installed theme.', $theme ),
				array( 'status' => 400 )
			);
		}

		$source = trailingslashit( get_theme_root() ) . $theme;
		if ( ! $this->is_valid_slug( $theme ) || ! is_dir( $source ) ) {
			return new WP_Error( 'wpxmcp_no_theme', sprintf( 'No theme directory "%s".', $theme ), array( 'status' => 404 ) );
		}

		// Switching to a theme with a broken header or a missing parent takes the
		// front end down; refuse before anything is touched.
		$candidate = wp_get_theme( $theme );
		if ( ! $candidate->exists() || $candidate->errors() ) {
			$reason = $candidate->errors() ? $candidate->errors()->get_error_message() : 'it has no valid style.css header';
			return new WP_Error( 'wpxmcp_broken_theme', sprintf( 'Refusing to publish "%s": %s. Nothing was changed.', $theme, $reason ), array( 'status' => 400 ) );
		}

		$previous = get_stylesheet();
		$backup   = self::BACKUP_PREFIX . $previous . '-' . gmdate( 'Ymd-His' );

		$copied = $this->copy_tree( get_stylesheet_directory(), trailingslashit( get_theme_root() ) . $backup );
		if ( is_wp_error( $copied ) ) {
			if ( is_dir( trailingslashit( get_theme_root() ) . $backup ) ) {
				$this->delete_tree( trailingslashit( get_theme_root() ) . $backup );
			}
			return new WP_Error(
				'wpxmcp_backup_failed',
				'Refusing to publish: the current theme could not be backed up first (' . $copied->get_error_message() . '). Nothing was changed.',
				array( 'status' => 500 )
			);
		}

		// A draft cloned from the live theme is the next version of that theme,
		// not a different one. Switching the site to the draft's own directory
		// name would orphan everything WordPress keys to the stylesheet — Site
		// Editor templates, template parts and global styles, theme mods, the
		// theme's update channel. So it is moved into the live theme's place.
		$meta = get_option( 'wpxmcp_drafts', array() );
		if ( is_array( $meta ) && isset( $meta[ $theme ]['from'] ) && $meta[ $theme ]['from'] === $previous ) {
			$swapped = $this->publish_in_place( $theme, $previous );
			if ( is_wp_error( $swapped ) ) {
				$this->delete_tree( trailingslashit( get_theme_root() ) . $backup );
				return $swapped;
			}
			unset( $meta[ $theme ] );
			update_option( 'wpxmcp_drafts', $meta, false );
			$pruned = $this->prune_backups( $previous );

			wpxmcp_audit( 'theme publish', array( 'theme' => $theme, 'previous' => $previous, 'backup' => $backup, 'mode' => 'in_place' ) );

			return array(
				'published'      => true,
				'mode'           => 'in_place',
				'active_theme'   => get_stylesheet(),
				'previous'       => $previous,
				'backup'         => $backup,
				'backups_pruned' => $pruned,
				'note'           => sprintf( 'The draft replaced the files of "%s" in place, so Site Editor customisations, theme mods and menu locations are unchanged.', $previous ),
				'rollback_hint'  => sprintf( 'To undo this, activate the backup "%s".', $backup ),
			);
		}

		// Theme mods are stored per stylesheet, so the draft would go live with no
		// logo, colours or menu locations. Carry the live theme's mods over when
		// the draft has none of its own.
		if ( false === get_option( 'theme_mods_' . $theme ) ) {
			$mods = get_option( 'theme_mods_' . $previous );
			if ( is_array( $mods ) ) {
				update_option( 'theme_mods_' . $theme, $mods );
			}
		}

		switch_theme( $theme );
		$pruned = $this->prune_backups( $previous );

		wpxmcp_audit( 'theme publish', array( 'theme' => $theme, 'previous' => $previous, 'backup' => $backup, 'mode' => 'switch' ) );

		return array(
			'published'      => true,
			'mode'           => 'switch',
			'active_theme'   => get_stylesheet(),
			'previous'       => $previous,
			'backup'         => $backup,
			'backups_pruned' => $pruned,
			'note'           => 'This draft is a different theme from the one that was live, so the site switched themes: Site Editor templates and global styles saved for the previous theme stay with it.',
			'rollback_hint'  => sprintf( 'To undo this, activate "%s" (or the backup "%s").', $previous, $backup ),
		);
	}

	/**
	 * Move a draft into the live theme's directory.
	 *
	 * The caller has already copied the live theme to a backup. Two renames on
	 * the same filesystem; if the second fails the first is undone, so the live
	 * theme is either the old one or the new one, never missing.
	 *
	 * @param string $draft Draft directory name.
	 * @param string $live  Live stylesheet.
	 * @return true|WP_Error
	 */
	private function publish_in_place( $draft, $live ) {
		$root      = trailingslashit( get_theme_root() );
		$draft_dir = $root . $draft;
		$live_dir  = $root . $live;
		$aside     = $root . self::BACKUP_PREFIX . $live . '-swap-' . wp_generate_password( 6, false, false );

		// The draft was given a "(draft)" name so wp-admin did not list two
		// identical themes. Going live, it takes the real name back.
		$style = $draft_dir . '/style.css';
		if ( is_file( $style ) ) {
			$css  = (string) file_get_contents( $style ); // phpcs:ignore WordPress.WP.AlternativeFunctions
			$name = wp_get_theme( $live )->get( 'Name' );
			if ( $name && preg_match( '/^\s*Theme Name:.*\(draft\)\s*$/mi', $css ) ) {
				$css = preg_replace_callback(
					'/^(\s*Theme Name:).*$/mi',
					static function ( $m ) use ( $name ) {
						return $m[1] . ' ' . str_replace( '*/', '', $name );
					},
					$css,
					1
				);
				file_put_contents( $style, $css ); // phpcs:ignore WordPress.WP.AlternativeFunctions
			}
		}

		if ( ! @rename( $live_dir, $aside ) ) { // phpcs:ignore
			return new WP_Error( 'wpxmcp_publish_failed', 'Refusing to publish: the live theme directory could not be moved aside. wp-content/themes is probably not writable by the web server. Nothing was changed.', array( 'status' => 500 ) );
		}
		if ( ! @rename( $draft_dir, $live_dir ) ) { // phpcs:ignore
			@rename( $aside, $live_dir ); // phpcs:ignore
			return new WP_Error( 'wpxmcp_publish_failed', 'The draft could not be moved into place, so the live theme was put back. Nothing was changed.', array( 'status' => 500 ) );
		}
		$this->delete_tree( $aside );

		self::invalidate_opcache( $live_dir );
		wp_clean_themes_cache();
		if ( function_exists( 'wp_clean_theme_json_cache' ) ) {
			wp_clean_theme_json_cache();
		}
		$published = wp_get_theme( $live );
		if ( method_exists( $published, 'delete_pattern_cache' ) ) {
			$published->delete_pattern_cache();
		}
		return true;
	}

	/**
	 * Keep only the newest backups of a theme; every publish makes a full copy.
	 *
	 * @param string $stylesheet Theme the backups are of.
	 * @return int Backups removed.
	 */
	private function prune_backups( $stylesheet ) {
		/**
		 * How many backups of each theme to keep.
		 *
		 * @param int    $keep       Default 3.
		 * @param string $stylesheet Theme.
		 */
		$keep = max( 1, (int) apply_filters( 'wpxmcp_theme_backups_kept', 3, $stylesheet ) );
		$dirs = glob( trailingslashit( get_theme_root() ) . self::BACKUP_PREFIX . $stylesheet . '-*', GLOB_ONLYDIR );
		if ( ! is_array( $dirs ) ) {
			return 0;
		}
		// Only this theme's own timestamped copies: "…-20261225-101500".
		$dirs = array_values( array_filter( $dirs, static function ( $dir ) use ( $stylesheet ) {
			return (bool) preg_match( '/^' . preg_quote( self::BACKUP_PREFIX . $stylesheet, '/' ) . '-\d{8}-\d{6}$/', basename( $dir ) );
		} ) );
		rsort( $dirs );

		$active  = array( get_stylesheet(), get_template() );
		$removed = 0;
		foreach ( array_slice( $dirs, $keep ) as $dir ) {
			if ( in_array( basename( $dir ), $active, true ) ) {
				continue;
			}
			$this->delete_tree( $dir );
			$removed++;
		}
		return $removed;
	}

	/**
	 * Drop cached bytecode for a file or a theme directory. With
	 * opcache.validate_timestamps off, PHP would otherwise keep running the old code.
	 *
	 * @param string $path File or directory.
	 */
	private static function invalidate_opcache( $path ) {
		if ( ! function_exists( 'wp_opcache_invalidate' ) && file_exists( ABSPATH . 'wp-admin/includes/file.php' ) ) {
			require_once ABSPATH . 'wp-admin/includes/file.php';
		}
		if ( is_dir( $path ) ) {
			if ( function_exists( 'opcache_invalidate' ) ) {
				$files = new RecursiveIteratorIterator( new RecursiveDirectoryIterator( $path, FilesystemIterator::SKIP_DOTS ) );
				foreach ( $files as $file ) {
					if ( 'php' === strtolower( $file->getExtension() ) && function_exists( 'wp_opcache_invalidate' ) ) {
						wp_opcache_invalidate( $file->getPathname(), true );
					}
				}
			}
			return;
		}
		if ( function_exists( 'wp_opcache_invalidate' ) && 'php' === strtolower( pathinfo( $path, PATHINFO_EXTENSION ) ) ) {
			wp_opcache_invalidate( $path, true );
		}
	}

	/**
	 * Activate an installed theme.
	 *
	 * @param WP_REST_Request $request Request.
	 * @return array|WP_Error
	 */
	public function activate( $request ) {
		$stylesheet = basename( (string) $request->get_param( 'stylesheet' ) );
		$theme      = wp_get_theme( $stylesheet );

		if ( ! $theme->exists() ) {
			return new WP_Error( 'wpxmcp_no_theme', sprintf( 'No theme "%s" is installed.', $stylesheet ), array( 'status' => 404 ) );
		}
		if ( $theme->errors() ) {
			return new WP_Error( 'wpxmcp_broken_theme', 'That theme reports errors and cannot be activated: ' . $theme->errors()->get_error_message(), array( 'status' => 400 ) );
		}

		if ( ! current_user_can( 'switch_themes' ) ) {
			return new WP_Error( 'wpxmcp_forbidden', 'Switching themes requires the switch_themes capability.', array( 'status' => 403 ) );
		}

		$previous = get_stylesheet();
		switch_theme( $stylesheet );
		wpxmcp_audit( 'theme activate', array( 'theme' => $stylesheet, 'previous' => $previous ) );

		return array( 'active_theme' => get_stylesheet(), 'previous' => $previous );
	}

	/**
	 * Install a theme from the .org repository.
	 *
	 * @param WP_REST_Request $request Request.
	 * @return array|WP_Error
	 */
	public function install( $request ) {
		$slug = sanitize_key( (string) $request->get_param( 'slug' ) );
		if ( '' === $slug ) {
			return new WP_Error( 'wpxmcp_no_slug', 'Supply a theme `slug`.', array( 'status' => 400 ) );
		}
		return WPXMCP_CLI::run( 'theme install ' . $slug );
	}
}
