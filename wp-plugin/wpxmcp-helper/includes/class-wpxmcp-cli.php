<?php
/**
 * WP-CLI command emulation.
 *
 * These run in PHP inside WordPress, so no WP-CLI binary, shell access or SSH
 * is needed on the host. The allowlist is enforced here as well as in the MCP
 * server — the plugin must not trust its client.
 *
 * @package wpxmcp
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Emulated WP-CLI.
 */
class WPXMCP_CLI {

	/**
	 * Commands this plugin will run, mapped to handlers.
	 *
	 * @return array
	 */
	private static function commands() {
		return array(
			'cache flush'                => 'cmd_cache_flush',
			'core version'               => 'cmd_core_version',
			'core check-update'          => 'cmd_core_check_update',
			'core verify-checksums'      => 'cmd_core_verify_checksums',
			'cron event list'            => 'cmd_cron_event_list',
			'cron event run'             => 'cmd_cron_event_run',
			'db size'                    => 'cmd_db_size',
			'db tables'                  => 'cmd_db_tables',
			'option get'                 => 'cmd_option_get',
			'option list'                => 'cmd_option_list',
			'option update'              => 'cmd_option_update',
			'option delete'              => 'cmd_option_delete',
			'plugin list'                => 'cmd_plugin_list',
			'plugin get'                 => 'cmd_plugin_get',
			'plugin activate'            => 'cmd_plugin_activate',
			'plugin deactivate'          => 'cmd_plugin_deactivate',
			'plugin install'             => 'cmd_plugin_install',
			'plugin update'              => 'cmd_plugin_update',
			'plugin delete'              => 'cmd_plugin_delete',
			'post list'                  => 'cmd_post_list',
			'post meta get'              => 'cmd_post_meta_get',
			'post meta list'             => 'cmd_post_meta_list',
			'post meta update'           => 'cmd_post_meta_update',
			'post meta delete'           => 'cmd_post_meta_delete',
			'rewrite flush'              => 'cmd_rewrite_flush',
			'rewrite list'               => 'cmd_rewrite_list',
			'role list'                  => 'cmd_role_list',
			'search-replace'             => 'cmd_search_replace',
			'theme list'                 => 'cmd_theme_list',
			'theme get'                  => 'cmd_theme_get',
			'theme activate'             => 'cmd_theme_activate',
			'theme install'              => 'cmd_theme_install',
			'theme update'               => 'cmd_theme_update',
			'theme mod list'             => 'cmd_theme_mod_list',
			'theme mod get'              => 'cmd_theme_mod_get',
			'theme mod set'              => 'cmd_theme_mod_set',
			'transient delete'           => 'cmd_transient_delete',
			'transient get'              => 'cmd_transient_get',
			'user list'                  => 'cmd_user_list',
			'user get'                   => 'cmd_user_get',
			'user meta get'              => 'cmd_user_meta_get',
			'user meta update'           => 'cmd_user_meta_update',
			'user add-role'              => 'cmd_user_add_role',
			'user remove-role'           => 'cmd_user_remove_role',
			'menu list'                  => 'cmd_menu_list',
			'menu item list'             => 'cmd_menu_item_list',
			'sidebar list'               => 'cmd_sidebar_list',
			'widget list'                => 'cmd_widget_list',
			'maintenance-mode status'    => 'cmd_maintenance_status',
			'maintenance-mode activate'  => 'cmd_maintenance_activate',
			'maintenance-mode deactivate' => 'cmd_maintenance_deactivate',
		);
	}

	/**
	 * Parse and dispatch.
	 *
	 * @param string $input  Raw command, without the leading "wp".
	 * @param string $format Requested output format.
	 * @return array|WP_Error
	 */
	public static function run( $input, $format = 'json' ) {
		$input = trim( preg_replace( '/^wp\s+/', '', trim( $input ) ) );

		if ( '' === $input ) {
			return new WP_Error( 'wpxmcp_empty_command', 'No command supplied.', array( 'status' => 400 ) );
		}

		// Longest-prefix match, so "plugin activate x" beats "plugin".
		$commands = self::commands();
		$matched  = null;
		foreach ( array_keys( $commands ) as $candidate ) {
			if ( $input === $candidate || 0 === strpos( $input, $candidate . ' ' ) ) {
				if ( null === $matched || strlen( $candidate ) > strlen( $matched ) ) {
					$matched = $candidate;
				}
			}
		}

		if ( null === $matched ) {
			return new WP_Error(
				'wpxmcp_command_not_allowed',
				sprintf( 'The command "%s" is not on the allowlist. The allowlist is default-deny; see list_cli_commands for what is permitted.', esc_html( $input ) ),
				array( 'status' => 403 )
			);
		}

		$remainder = trim( substr( $input, strlen( $matched ) ) );
		list( $args, $flags ) = self::parse_args( $remainder );

		// Anything this emulation does not implement is refused, never ignored:
		// "search-replace a b wp_posts" must not quietly rewrite every table.
		list( $max_args, $known_flags ) = self::signature( $matched );
		if ( count( $args ) > $max_args ) {
			return new WP_Error(
				'wpxmcp_unsupported_argument',
				sprintf( '"%1$s" takes at most %2$d argument(s) here; %3$d were given. Extra arguments are not supported by this emulation — quote a value that contains spaces.', $matched, $max_args, count( $args ) ),
				array( 'status' => 400 )
			);
		}
		$unknown = array_diff( array_keys( $flags ), $known_flags, array( 'format' ) );
		if ( $unknown ) {
			return new WP_Error(
				'wpxmcp_unsupported_flag',
				sprintf( '"%1$s" does not support --%2$s here. Supported flags: %3$s.', $matched, implode( ', --', array_map( 'sanitize_key', $unknown ) ), $known_flags ? '--' . implode( ', --', $known_flags ) : 'none' ),
				array( 'status' => 400 )
			);
		}
		if ( isset( $flags['format'] ) ) {
			$value_commands = array( 'option update' => 1, 'post meta update' => 2, 'user meta update' => 2, 'theme mod set' => 1 );
			if ( isset( $value_commands[ $matched ] ) ) {
				// As in WP-CLI, --format=json on a write describes the value being stored.
				$index = $value_commands[ $matched ];
				if ( 'json' === $flags['format'] && isset( $args[ $index ] ) ) {
					$decoded = json_decode( $args[ $index ], true );
					if ( null === $decoded && 'null' !== strtolower( trim( $args[ $index ] ) ) ) {
						return new WP_Error( 'wpxmcp_invalid_json', 'The value is not valid JSON, so nothing was written.', array( 'status' => 400 ) );
					}
					$args[ $index ] = $decoded;
				} elseif ( 'json' !== $flags['format'] && 'plaintext' !== $flags['format'] ) {
					return new WP_Error( 'wpxmcp_unsupported_flag', sprintf( '"%s" accepts --format=json or --format=plaintext only.', $matched ), array( 'status' => 400 ) );
				}
			} elseif ( in_array( $flags['format'], array( 'json', 'table', 'csv', 'count', 'ids' ), true ) ) {
				$format = $flags['format'];
			} else {
				return new WP_Error( 'wpxmcp_unsupported_flag', 'Supported output formats: json, table, csv, count, ids.', array( 'status' => 400 ) );
			}
		}

		$handler = array( __CLASS__, $commands[ $matched ] );
		if ( ! is_callable( $handler ) ) {
			return new WP_Error( 'wpxmcp_not_implemented', sprintf( '"%s" is allowlisted but not implemented.', $matched ), array( 'status' => 501 ) );
		}

		try {
			$result = call_user_func( $handler, $args, $flags );
		} catch ( Throwable $e ) {
			return new WP_Error( 'wpxmcp_command_failed', $e->getMessage(), array( 'status' => 500 ) );
		}

		if ( is_wp_error( $result ) ) {
			// Commands raise WP_Error without a status; a refusal or bad argument is
			// a client error, not a server fault. Preserve any status already set.
			$data = $result->get_error_data();
			if ( ! is_array( $data ) || ! isset( $data['status'] ) ) {
				$client_errors = array( 'wpxmcp_protected_option', 'wpxmcp_missing_arg', 'wpxmcp_not_found', 'wpxmcp_plugin_active', 'wpxmcp_empty_search', 'wpxmcp_forbidden', 'wpxmcp_broken_theme' );
				$status        = in_array( $result->get_error_code(), $client_errors, true ) ? 400 : 500;
				if ( in_array( $result->get_error_code(), array( 'wpxmcp_protected_option', 'wpxmcp_forbidden' ), true ) ) {
					$status = 403;
				}
				$result->add_data( array( 'status' => $status ), $result->get_error_code() );
			}
			return $result;
		}

		return array(
			'command'   => $matched,
			'args'      => $args,
			'flags'     => $flags,
			'exit_code' => 0,
			'data'      => $result,
			'stdout'    => self::format_output( $result, $format ),
		);
	}

	/**
	 * What each command accepts: the most positional arguments, and its flags.
	 *
	 * @param string $command Matched command.
	 * @return array{0:int,1:string[]}
	 */
	private static function signature( $command ) {
		$flags = array(
			'option list'    => array( 'search', 'limit' ),
			'plugin list'    => array( 'status' ),
			'plugin install' => array( 'activate' ),
			'post list'      => array( 'post_type', 'post_status', 'posts_per_page', 's' ),
			'search-replace' => array( 'dry-run' ),
			'user list'      => array( 'number', 'role' ),
		);
		$three = array( 'post meta update', 'user meta update' );
		$two   = array( 'option update', 'post meta get', 'post meta delete', 'search-replace', 'theme mod set', 'user meta get', 'user add-role', 'user remove-role' );
		$one   = array(
			'cron event run', 'option get', 'option delete', 'plugin get', 'plugin activate', 'plugin deactivate', 'plugin install',
			'plugin update', 'plugin delete', 'post meta list', 'theme get', 'theme activate', 'theme install', 'theme update',
			'theme mod get', 'transient delete', 'transient get', 'user get', 'menu item list', 'widget list',
		);
		$max = in_array( $command, $three, true ) ? 3 : ( in_array( $command, $two, true ) ? 2 : ( in_array( $command, $one, true ) ? 1 : 0 ) );
		return array( $max, isset( $flags[ $command ] ) ? $flags[ $command ] : array() );
	}

	/**
	 * Splits positional arguments from --flags, honouring quotes.
	 *
	 * @param string $input Remainder of the command line.
	 * @return array{0:array,1:array}
	 */
	private static function parse_args( $input ) {
		$args  = array();
		$flags = array();

		if ( '' === trim( $input ) ) {
			return array( $args, $flags );
		}

		preg_match_all( '/(?:--([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|\'([^\']*)\'|(\S+)))?)|"([^"]*)"|\'([^\']*)\'|(\S+)/', $input, $matches, PREG_SET_ORDER );

		foreach ( $matches as $match ) {
			if ( ! empty( $match[1] ) ) {
				$value = '';
				foreach ( array( 2, 3, 4 ) as $index ) {
					if ( isset( $match[ $index ] ) && '' !== $match[ $index ] ) {
						$value = $match[ $index ];
						break;
					}
				}
				$flags[ $match[1] ] = ( '' === $value ) ? true : $value;
				continue;
			}
			foreach ( array( 5, 6, 7 ) as $index ) {
				if ( isset( $match[ $index ] ) && '' !== $match[ $index ] ) {
					$args[] = $match[ $index ];
					break;
				}
			}
		}

		return array( $args, $flags );
	}

	/**
	 * Renders a result in the requested shape.
	 *
	 * @param mixed  $data   Result.
	 * @param string $format json|table|csv|count|ids.
	 * @return string
	 */
	private static function format_output( $data, $format ) {
		if ( 'count' === $format ) {
			return (string) ( is_array( $data ) ? count( $data ) : 1 );
		}
		if ( 'ids' === $format && is_array( $data ) ) {
			$ids = array();
			foreach ( $data as $row ) {
				if ( is_array( $row ) && isset( $row['ID'] ) ) {
					$ids[] = $row['ID'];
				} elseif ( is_array( $row ) && isset( $row['id'] ) ) {
					$ids[] = $row['id'];
				}
			}
			return implode( ' ', $ids );
		}
		if ( ( 'table' === $format || 'csv' === $format ) && is_array( $data ) && isset( $data[0] ) && is_array( $data[0] ) ) {
			$columns = array_keys( $data[0] );
			$lines   = array( implode( 'csv' === $format ? ',' : "\t", $columns ) );
			foreach ( $data as $row ) {
				$cells = array();
				foreach ( $columns as $column ) {
					$value   = isset( $row[ $column ] ) ? $row[ $column ] : '';
					$cells[] = is_scalar( $value ) ? (string) $value : wp_json_encode( $value );
				}
				$lines[] = implode( 'csv' === $format ? ',' : "\t", $cells );
			}
			return implode( "\n", $lines );
		}
		return wp_json_encode( $data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES );
	}

	/* ------------------------------------------------------------------ *
	 * Commands
	 * ------------------------------------------------------------------ */

	/** @return array */
	public static function cmd_cache_flush() {
		wp_cache_flush();
		return array( 'success' => true, 'message' => 'Object cache flushed. Page caches from caching plugins are separate and may still be serving old output.' );
	}

	/** @return array */
	public static function cmd_core_version() {
		global $wp_version;
		return array( 'version' => $wp_version );
	}

	/** @return array */
	public static function cmd_core_check_update() {
		require_once ABSPATH . 'wp-admin/includes/update.php';
		wp_version_check();
		$updates = get_core_updates();
		return array( 'updates' => $updates );
	}

	/** @return array */
	public static function cmd_core_verify_checksums() {
		global $wp_version;

		$response = wp_remote_get( 'https://api.wordpress.org/core/checksums/1.0/?version=' . rawurlencode( $wp_version ) . '&locale=en_US' );
		if ( is_wp_error( $response ) ) {
			return new WP_Error( 'wpxmcp_checksums_unavailable', 'Could not reach api.wordpress.org: ' . $response->get_error_message() );
		}

		$body = json_decode( wp_remote_retrieve_body( $response ), true );
		if ( empty( $body['checksums'] ) ) {
			return new WP_Error( 'wpxmcp_checksums_unavailable', 'No checksums published for version ' . $wp_version . '.' );
		}

		$modified = array();
		$missing  = array();

		foreach ( $body['checksums'] as $file => $checksum ) {
			// wp-content is expected to differ; only core files matter.
			if ( 0 === strpos( $file, 'wp-content/' ) ) {
				continue;
			}
			$path = ABSPATH . $file;
			if ( ! file_exists( $path ) ) {
				$missing[] = $file;
				continue;
			}
			if ( md5_file( $path ) !== $checksum ) {
				$modified[] = $file;
			}
		}

		return array(
			'version'        => $wp_version,
			'modified_files' => $modified,
			'missing_files'  => $missing,
			'verdict'        => ( empty( $modified ) && empty( $missing ) )
				? 'All core files match the official checksums.'
				: 'Core files differ from the official release. Unexpected modifications are a common sign of compromise — investigate before dismissing them.',
		);
	}

	/** @return array */
	public static function cmd_cron_event_list() {
		$crons = _get_cron_array();
		$out   = array();
		foreach ( (array) $crons as $timestamp => $hooks ) {
			foreach ( $hooks as $hook => $events ) {
				foreach ( $events as $event ) {
					$out[] = array(
						'hook'          => $hook,
						'next_run_gmt'  => gmdate( 'c', $timestamp ),
						'next_run_in_s' => $timestamp - time(),
						'schedule'      => isset( $event['schedule'] ) ? $event['schedule'] : 'one-off',
					);
				}
			}
		}
		return $out;
	}

	/**
	 * @param array $args Positional args.
	 * @return array|WP_Error
	 */
	public static function cmd_cron_event_run( $args ) {
		if ( empty( $args[0] ) ) {
			return new WP_Error( 'wpxmcp_missing_arg', 'Supply the hook name to run.' );
		}

		// Like WP-CLI, run only scheduled events, each with the arguments it was
		// scheduled with — firing an arbitrary action with none is not a cron run
		// and fatals callbacks that expect their arguments.
		$ran = 0;
		foreach ( (array) _get_cron_array() as $timestamp => $hooks ) {
			if ( empty( $hooks[ $args[0] ] ) ) {
				continue;
			}
			foreach ( $hooks[ $args[0] ] as $event ) {
				$event_args = isset( $event['args'] ) ? (array) $event['args'] : array();
				do_action_ref_array( $args[0], $event_args );
				$ran++;
			}
		}

		if ( 0 === $ran ) {
			return new WP_Error( 'wpxmcp_not_found', sprintf( 'No scheduled cron event with the hook "%s". See cron event list.', $args[0] ) );
		}

		wpxmcp_audit( 'cli cron event run', array( 'hook' => $args[0], 'events' => $ran ) );
		return array( 'success' => true, 'hook' => $args[0], 'events_run' => $ran );
	}

	/** @return array */
	public static function cmd_db_size() {
		global $wpdb;
		$rows  = $wpdb->get_results( "SHOW TABLE STATUS", ARRAY_A ); // phpcs:ignore WordPress.DB
		$total = 0;
		foreach ( (array) $rows as $row ) {
			$total += (int) $row['Data_length'] + (int) $row['Index_length'];
		}
		return array( 'bytes' => $total, 'mb' => round( $total / 1048576, 2 ), 'tables' => count( (array) $rows ) );
	}

	/** @return array */
	public static function cmd_db_tables() {
		global $wpdb;
		$rows = $wpdb->get_results( "SHOW TABLE STATUS", ARRAY_A ); // phpcs:ignore WordPress.DB
		$out  = array();
		foreach ( (array) $rows as $row ) {
			$out[] = array(
				'name'  => $row['Name'],
				'rows'  => (int) $row['Rows'],
				'bytes' => (int) $row['Data_length'] + (int) $row['Index_length'],
			);
		}
		return $out;
	}

	/**
	 * @param array $args Args.
	 * @return mixed
	 */
	public static function cmd_option_get( $args ) {
		if ( empty( $args[0] ) ) {
			return new WP_Error( 'wpxmcp_missing_arg', 'Supply the option name.' );
		}
		return array( 'name' => $args[0], 'value' => wpxmcp_read_option( $args[0] ) );
	}

	/**
	 * @param array $args  Args.
	 * @param array $flags Flags.
	 * @return array
	 */
	public static function cmd_option_list( $args, $flags ) {
		global $wpdb;
		$search = isset( $flags['search'] ) ? (string) $flags['search'] : '';
		$limit  = isset( $flags['limit'] ) ? min( 1000, max( 1, (int) $flags['limit'] ) ) : 100;

		if ( $search ) {
			$rows = $wpdb->get_results( $wpdb->prepare( // phpcs:ignore WordPress.DB
				"SELECT option_name, autoload, LENGTH(option_value) AS len FROM {$wpdb->options} WHERE option_name LIKE %s ORDER BY len DESC LIMIT %d",
				'%' . $wpdb->esc_like( str_replace( '*', '', $search ) ) . '%',
				$limit
			), ARRAY_A );
		} else {
			$rows = $wpdb->get_results( $wpdb->prepare( // phpcs:ignore WordPress.DB
				"SELECT option_name, autoload, LENGTH(option_value) AS len FROM {$wpdb->options} ORDER BY len DESC LIMIT %d",
				$limit
			), ARRAY_A );
		}
		return (array) $rows;
	}

	/**
	 * @param array $args Args.
	 * @return array|WP_Error
	 */
	public static function cmd_option_update( $args ) {
		if ( count( $args ) < 2 ) {
			return new WP_Error( 'wpxmcp_missing_arg', 'Usage: option update <name> <value>' );
		}
		if ( wpxmcp_is_protected_option( $args[0] ) ) {
			return new WP_Error( 'wpxmcp_protected_option', sprintf( '"%s" is protected — writing it can lock you out of the site or bypass wpxmcp\'s safeguards.', $args[0] ) );
		}
		$previous = get_option( $args[0] );
		update_option( $args[0], $args[1] );
		wpxmcp_audit( 'cli option update', array( 'name' => $args[0] ) );
		return array( 'name' => $args[0], 'previous' => $previous, 'value' => get_option( $args[0] ) );
	}

	/**
	 * @param array $args Args.
	 * @return array|WP_Error
	 */
	public static function cmd_option_delete( $args ) {
		if ( empty( $args[0] ) ) {
			return new WP_Error( 'wpxmcp_missing_arg', 'Supply the option name.' );
		}
		if ( wpxmcp_is_protected_option( $args[0] ) ) {
			return new WP_Error( 'wpxmcp_protected_option', sprintf( '"%s" is protected — deleting it can lock you out of the site or bypass wpxmcp\'s safeguards.', $args[0] ) );
		}
		$deleted = delete_option( $args[0] );
		wpxmcp_audit( 'cli option delete', array( 'name' => $args[0] ) );
		return array( 'name' => $args[0], 'deleted' => $deleted );
	}

	/**
	 * @param array $args  Args.
	 * @param array $flags Flags.
	 * @return array
	 */
	public static function cmd_plugin_list( $args, $flags ) {
		if ( ! function_exists( 'get_plugins' ) ) {
			require_once ABSPATH . 'wp-admin/includes/plugin.php';
		}
		$plugins = get_plugins();
		$updates = get_site_transient( 'update_plugins' );
		$status  = isset( $flags['status'] ) ? (string) $flags['status'] : '';
		$out     = array();

		foreach ( $plugins as $file => $data ) {
			$active = is_plugin_active( $file );
			$state  = $active ? 'active' : 'inactive';
			if ( $status && $status !== $state ) {
				continue;
			}
			$out[] = array(
				'name'    => $data['Name'],
				'plugin'  => $file,
				'status'  => $state,
				'version' => $data['Version'],
				'update'  => isset( $updates->response[ $file ] ) ? 'available' : 'none',
				'update_version' => isset( $updates->response[ $file ]->new_version ) ? $updates->response[ $file ]->new_version : null,
			);
		}
		return $out;
	}

	/**
	 * @param array $args Args.
	 * @return array|WP_Error
	 */
	public static function cmd_plugin_get( $args ) {
		if ( ! function_exists( 'get_plugins' ) ) {
			require_once ABSPATH . 'wp-admin/includes/plugin.php';
		}
		if ( empty( $args[0] ) ) {
			return new WP_Error( 'wpxmcp_missing_arg', 'Supply the plugin slug or file.' );
		}
		foreach ( get_plugins() as $file => $data ) {
			if ( $file === $args[0] || 0 === strpos( $file, $args[0] . '/' ) || $args[0] === dirname( $file ) ) {
				return array_merge( array( 'plugin' => $file, 'status' => is_plugin_active( $file ) ? 'active' : 'inactive' ), $data );
			}
		}
		return new WP_Error( 'wpxmcp_not_found', sprintf( 'No installed plugin matching "%s".', $args[0] ) );
	}

	/**
	 * @param array $args Args.
	 * @return array|WP_Error
	 */
	public static function cmd_plugin_activate( $args ) {
		if ( ! function_exists( 'activate_plugin' ) ) {
			require_once ABSPATH . 'wp-admin/includes/plugin.php';
		}
		if ( ! current_user_can( 'activate_plugins' ) ) {
			return self::forbidden( 'activate_plugins' );
		}
		$file = self::resolve_plugin_file( $args[0] ?? '' );
		if ( is_wp_error( $file ) ) {
			return $file;
		}
		$result = activate_plugin( $file );
		if ( is_wp_error( $result ) ) {
			return $result;
		}
		wpxmcp_audit( 'cli plugin activate', array( 'plugin' => $file ) );
		return array( 'success' => true, 'plugin' => $file, 'status' => 'active' );
	}

	/**
	 * @param array $args Args.
	 * @return array|WP_Error
	 */
	public static function cmd_plugin_deactivate( $args ) {
		if ( ! function_exists( 'deactivate_plugins' ) ) {
			require_once ABSPATH . 'wp-admin/includes/plugin.php';
		}
		if ( ! current_user_can( 'activate_plugins' ) ) {
			return self::forbidden( 'activate_plugins' );
		}
		$file = self::resolve_plugin_file( $args[0] ?? '' );
		if ( is_wp_error( $file ) ) {
			return $file;
		}
		deactivate_plugins( $file );
		wpxmcp_audit( 'cli plugin deactivate', array( 'plugin' => $file ) );
		return array( 'success' => true, 'plugin' => $file, 'status' => 'inactive' );
	}

	/**
	 * @param array $args  Args.
	 * @param array $flags Flags.
	 * @return array|WP_Error
	 */
	public static function cmd_plugin_install( $args, $flags ) {
		if ( empty( $args[0] ) ) {
			return new WP_Error( 'wpxmcp_missing_arg', 'Supply the plugin slug.' );
		}
		$result = self::install_package( 'plugin', $args[0] );
		if ( is_wp_error( $result ) ) {
			return $result;
		}
		if ( ! empty( $flags['activate'] ) ) {
			$activated = self::cmd_plugin_activate( array( $args[0] ) );
			if ( is_wp_error( $activated ) ) {
				$result['activated']        = false;
				$result['activation_error'] = $activated->get_error_message();
			} else {
				$result['activated'] = true;
			}
		}
		return $result;
	}

	/**
	 * @param array $args Args.
	 * @return array|WP_Error
	 */
	public static function cmd_plugin_update( $args ) {
		require_once ABSPATH . 'wp-admin/includes/class-wp-upgrader.php';
		require_once ABSPATH . 'wp-admin/includes/plugin.php';
		require_once ABSPATH . 'wp-admin/includes/update.php';

		if ( ! current_user_can( 'update_plugins' ) ) {
			return self::forbidden( 'update_plugins' );
		}

		$file = self::resolve_plugin_file( $args[0] ?? '' );
		if ( is_wp_error( $file ) ) {
			return $file;
		}

		wp_update_plugins();
		$upgrader = new Plugin_Upgrader( new WP_Ajax_Upgrader_Skin() );
		$result   = $upgrader->upgrade( $file );

		if ( is_wp_error( $result ) ) {
			return $result;
		}
		wpxmcp_audit( 'cli plugin update', array( 'plugin' => $file ) );
		return array( 'success' => (bool) $result, 'plugin' => $file );
	}

	/**
	 * @param array $args Args.
	 * @return array|WP_Error
	 */
	public static function cmd_plugin_delete( $args ) {
		require_once ABSPATH . 'wp-admin/includes/plugin.php';
		require_once ABSPATH . 'wp-admin/includes/file.php';

		if ( ! current_user_can( 'delete_plugins' ) ) {
			return self::forbidden( 'delete_plugins' );
		}

		$file = self::resolve_plugin_file( $args[0] ?? '' );
		if ( is_wp_error( $file ) ) {
			return $file;
		}
		if ( is_plugin_active( $file ) ) {
			return new WP_Error( 'wpxmcp_plugin_active', 'Deactivate the plugin before deleting it.' );
		}
		$deleted = delete_plugins( array( $file ) );
		if ( is_wp_error( $deleted ) ) {
			return $deleted;
		}
		wpxmcp_audit( 'cli plugin delete', array( 'plugin' => $file ) );
		return array( 'success' => true, 'plugin' => $file );
	}

	/**
	 * @param array $args  Args.
	 * @param array $flags Flags.
	 * @return array
	 */
	public static function cmd_post_list( $args, $flags ) {
		$query = new WP_Query( array(
			'post_type'      => isset( $flags['post_type'] ) ? explode( ',', (string) $flags['post_type'] ) : 'post',
			'post_status'    => isset( $flags['post_status'] ) ? explode( ',', (string) $flags['post_status'] ) : 'any',
			'posts_per_page' => isset( $flags['posts_per_page'] ) ? min( 500, max( 1, (int) $flags['posts_per_page'] ) ) : 20,
			's'              => isset( $flags['s'] ) ? (string) $flags['s'] : '',
			'no_found_rows'  => true,
		) );

		$out = array();
		foreach ( $query->posts as $post ) {
			$out[] = array(
				'ID'          => $post->ID,
				'post_title'  => $post->post_title,
				'post_name'   => $post->post_name,
				'post_status' => $post->post_status,
				'post_type'   => $post->post_type,
				'post_date'   => $post->post_date,
			);
		}
		return $out;
	}

	/**
	 * @param array $args Args.
	 * @return mixed
	 */
	public static function cmd_post_meta_get( $args ) {
		if ( count( $args ) < 2 ) {
			return new WP_Error( 'wpxmcp_missing_arg', 'Usage: post meta get <id> <key>' );
		}
		return array( 'post_id' => (int) $args[0], 'key' => $args[1], 'value' => get_post_meta( (int) $args[0], $args[1], true ) );
	}

	/**
	 * @param array $args Args.
	 * @return array
	 */
	public static function cmd_post_meta_list( $args ) {
		$post_id = (int) ( $args[0] ?? 0 );
		$out     = array();
		foreach ( (array) get_post_meta( $post_id ) as $key => $values ) {
			$value = maybe_unserialize( $values[0] );
			$out[] = array(
				'post_id' => $post_id,
				'meta_key' => $key,
				'meta_value' => is_scalar( $value ) ? ( strlen( (string) $value ) > 500 ? substr( (string) $value, 0, 500 ) . '…' : $value ) : '[' . gettype( $value ) . ']',
			);
		}
		return $out;
	}

	/**
	 * @param array $args Args.
	 * @return array|WP_Error
	 */
	public static function cmd_post_meta_update( $args ) {
		if ( count( $args ) < 3 ) {
			return new WP_Error( 'wpxmcp_missing_arg', 'Usage: post meta update <id> <key> <value>' );
		}
		update_post_meta( (int) $args[0], $args[1], wp_slash( $args[2] ) );
		wpxmcp_audit( 'cli post meta update', array( 'post_id' => (int) $args[0], 'key' => $args[1] ) );
		return array( 'success' => true, 'post_id' => (int) $args[0], 'key' => $args[1] );
	}

	/**
	 * @param array $args Args.
	 * @return array|WP_Error
	 */
	public static function cmd_post_meta_delete( $args ) {
		if ( count( $args ) < 2 ) {
			return new WP_Error( 'wpxmcp_missing_arg', 'Usage: post meta delete <id> <key>' );
		}
		delete_post_meta( (int) $args[0], $args[1] );
		wpxmcp_audit( 'cli post meta delete', array( 'post_id' => (int) $args[0], 'key' => $args[1] ) );
		return array( 'success' => true, 'post_id' => (int) $args[0], 'key' => $args[1] );
	}

	/** @return array */
	public static function cmd_rewrite_flush() {
		flush_rewrite_rules( false );
		wpxmcp_audit( 'cli rewrite flush' );
		return array( 'success' => true, 'message' => 'Rewrite rules flushed.' );
	}

	/** @return array */
	public static function cmd_rewrite_list() {
		global $wp_rewrite;
		$rules = $wp_rewrite->wp_rewrite_rules();
		$out   = array();
		foreach ( (array) $rules as $pattern => $target ) {
			$out[] = array( 'match' => $pattern, 'query' => $target );
		}
		return array_slice( $out, 0, 200 );
	}

	/** @return array */
	public static function cmd_role_list() {
		$out = array();
		foreach ( wp_roles()->roles as $slug => $role ) {
			$out[] = array( 'name' => $slug, 'role' => $role['name'], 'capabilities' => count( array_filter( (array) $role['capabilities'] ) ) );
		}
		return $out;
	}

	/**
	 * Search and replace across the database.
	 *
	 * Always honours --dry-run; the MCP server forces a dry run before the real one.
	 *
	 * @param array $args  Args.
	 * @param array $flags Flags.
	 * @return array|WP_Error
	 */
	public static function cmd_search_replace( $args, $flags ) {
		global $wpdb;

		if ( count( $args ) < 2 ) {
			return new WP_Error( 'wpxmcp_missing_arg', 'Usage: search-replace <old> <new> [--dry-run]' );
		}

		$old     = (string) $args[0];
		$new     = (string) $args[1];
		$dry_run = ! empty( $flags['dry-run'] );

		if ( '' === $old ) {
			return new WP_Error( 'wpxmcp_empty_search', 'The search string cannot be empty.' );
		}

		// Dry run first, enforced here rather than trusted to the client: a real
		// replace needs a dry run of the same arguments by the same user within
		// the last ten minutes, and consumes it.
		$preview_key = 'wpxmcp_sr_' . md5( get_current_user_id() . "\0" . $old . "\0" . $new );
		if ( ! $dry_run ) {
			if ( ! get_transient( $preview_key ) ) {
				return new WP_Error(
					'wpxmcp_dry_run_required',
					'Run this search-replace with --dry-run first and review the report; the real run is accepted for ten minutes afterwards.',
					array( 'status' => 409 )
				);
			}
			delete_transient( $preview_key );
		}

		// Restricted to the tables where content actually lives; core structural
		// tables are excluded so a replace cannot corrupt the install.
		// The plugin's own options (snippets, audit log) are excluded: rewriting
		// an active snippet's code here would run it without wp-admin review.
		$targets = array(
			$wpdb->posts    => array( 'ID', array( 'post_content', 'post_title', 'post_excerpt' ), '' ),
			$wpdb->postmeta => array( 'meta_id', array( 'meta_value' ), '' ),
			$wpdb->options  => array( 'option_id', array( 'option_value' ), " AND option_name NOT LIKE 'wpxmcp\\_%'", 'option_name' ),
			$wpdb->comments => array( 'comment_ID', array( 'comment_content' ), '' ),
			$wpdb->terms    => array( 'term_id', array( 'name' ), '' ),
		);

		$report    = array();
		$changed   = 0;
		$truncated = array();
		$skipped   = 0;
		$protected = 0;

		foreach ( $targets as $table => $spec ) {
			list( $pk, $columns, $extra_where ) = $spec;
			$name_column                        = isset( $spec[3] ) ? $spec[3] : '';

			foreach ( $columns as $column ) {
				$rows = $wpdb->get_results( $wpdb->prepare( // phpcs:ignore WordPress.DB
					"SELECT `$pk` AS pk, `$column` AS val" . ( $name_column ? ", `$name_column` AS row_name" : '' ) . " FROM `$table` WHERE `$column` LIKE %s",
					'%' . $wpdb->esc_like( $old ) . '%'
				) . $extra_where . ' LIMIT 5000', ARRAY_A );

				if ( empty( $rows ) ) {
					continue;
				}
				if ( count( $rows ) >= 5000 ) {
					$truncated[] = $table . '.' . $column;
				}

				$count   = 0;
				$samples = array();

				foreach ( $rows as $row ) {
					$value = $row['val'];

					// The options every other write path protects stay protected here:
					// replacing "subscriber" with "administrator" must not reach
					// default_role, nor a replace reach the role table or the active
					// plugin list. The two address options are what a domain move is for.
					if ( isset( $row['row_name'] )
						&& ! in_array( strtolower( $row['row_name'] ), array( 'siteurl', 'home' ), true )
						&& wpxmcp_is_protected_option( $row['row_name'] ) ) {
						$protected++;
						continue;
					}

					// Serialised data must be replaced structurally, never by string
					// substitution, or the length prefixes break and the value is lost.
					if ( is_serialized( $value ) ) {
						// These columns hold text anyone can submit — a comment, a post
						// title. Objects are never instantiated: a crafted payload would
						// otherwise run a plugin's __wakeup/__destruct chain, even on a
						// dry run. They come back as __PHP_Incomplete_Class, which
						// deep_replace leaves alone and serialize() writes back intact.
						$unserialized = @unserialize( trim( $value ), array( 'allowed_classes' => false ) ); // phpcs:ignore
						if ( false === $unserialized && 'b:0;' !== trim( $value ) ) {
							// Corrupt serialisation: re-serialising false would destroy it.
							$skipped++;
							continue;
						}
						$replaced  = self::deep_replace( $unserialized, $old, $new );
						$new_value = maybe_serialize( $replaced );
					} else {
						$new_value = str_replace( $old, $new, $value );
					}

					if ( $new_value === $value ) {
						continue;
					}

					$count++;
					if ( count( $samples ) < 3 ) {
						$samples[] = array(
							'pk'     => $row['pk'],
							'before' => substr( (string) $value, 0, 200 ),
							'after'  => substr( (string) $new_value, 0, 200 ),
						);
					}

					if ( ! $dry_run ) {
						$wpdb->update( $table, array( $column => $new_value ), array( $pk => $row['pk'] ) ); // phpcs:ignore WordPress.DB
					}
				}

				if ( $count > 0 ) {
					$changed  += $count;
					$report[] = array(
						'table'   => $table,
						'column'  => $column,
						'rows'    => $count,
						'samples' => $samples,
					);
				}
			}
		}

		if ( $dry_run ) {
			set_transient( $preview_key, 1, 10 * MINUTE_IN_SECONDS );
		} else {
			wp_cache_flush();
			wpxmcp_audit( 'cli search-replace', array( 'old' => $old, 'new' => $new, 'rows' => $changed ) );
		}

		return array(
			'dry_run'       => $dry_run,
			'search'        => $old,
			'replace'       => $new,
			'rows_affected' => $changed,
			'report'        => $report,
			'skipped_corrupt_serialized' => $skipped,
			'skipped_protected_options'  => $protected,
			'incomplete'    => empty( $truncated ) ? null : 'More than 5000 matching rows in ' . implode( ', ', $truncated ) . ' — only the first 5000 were processed. Dry-run and apply again to continue.',
			'note'          => $dry_run
				? 'Dry run — nothing was written. Serialised values are handled structurally, so lengths stay correct.'
				: 'Applied, and the object cache was flushed. Page caches from caching plugins are separate.',
		);
	}

	/**
	 * Recursive replace that preserves array and object structure.
	 *
	 * @param mixed  $data Data.
	 * @param string $old  Needle.
	 * @param string $new  Replacement.
	 * @return mixed
	 */
	private static function deep_replace( $data, $old, $new ) {
		if ( is_string( $data ) ) {
			return str_replace( $old, $new, $data );
		}
		if ( is_array( $data ) ) {
			$out = array();
			foreach ( $data as $key => $value ) {
				$out[ $key ] = self::deep_replace( $value, $old, $new );
			}
			return $out;
		}
		if ( $data instanceof __PHP_Incomplete_Class ) {
			// Its class is not loaded, so its properties cannot be written back.
			return $data;
		}
		if ( is_object( $data ) ) {
			$clone = clone $data;
			foreach ( get_object_vars( $clone ) as $key => $value ) {
				$clone->$key = self::deep_replace( $value, $old, $new );
			}
			return $clone;
		}
		return $data;
	}

	/**
	 * @param array $args  Args.
	 * @param array $flags Flags.
	 * @return array
	 */
	public static function cmd_theme_list( $args, $flags ) {
		$out     = array();
		$current = get_stylesheet();
		$updates = get_site_transient( 'update_themes' );

		foreach ( wp_get_themes() as $slug => $theme ) {
			$out[] = array(
				'name'    => $theme->get( 'Name' ),
				'stylesheet' => $slug,
				'status'  => $slug === $current ? 'active' : 'inactive',
				'version' => $theme->get( 'Version' ),
				'update'  => isset( $updates->response[ $slug ] ) ? 'available' : 'none',
			);
		}
		return $out;
	}

	/**
	 * @param array $args Args.
	 * @return array|WP_Error
	 */
	public static function cmd_theme_get( $args ) {
		if ( empty( $args[0] ) ) {
			return new WP_Error( 'wpxmcp_missing_arg', 'Supply the theme stylesheet.' );
		}
		$theme = wp_get_theme( $args[0] );
		if ( ! $theme->exists() ) {
			return new WP_Error( 'wpxmcp_not_found', sprintf( 'No theme "%s" is installed.', $args[0] ) );
		}
		return array(
			'name'        => $theme->get( 'Name' ),
			'stylesheet'  => $theme->get_stylesheet(),
			'template'    => $theme->get_template(),
			'version'     => $theme->get( 'Version' ),
			'author'      => wp_strip_all_tags( (string) $theme->get( 'Author' ) ),
			'description' => wp_strip_all_tags( (string) $theme->get( 'Description' ) ),
			'status'      => get_stylesheet() === $theme->get_stylesheet() ? 'active' : 'inactive',
		);
	}

	/**
	 * @param array $args Args.
	 * @return array|WP_Error
	 */
	public static function cmd_theme_activate( $args ) {
		if ( empty( $args[0] ) ) {
			return new WP_Error( 'wpxmcp_missing_arg', 'Supply the theme stylesheet.' );
		}
		$theme = wp_get_theme( $args[0] );
		if ( ! $theme->exists() ) {
			return new WP_Error( 'wpxmcp_not_found', sprintf( 'No theme "%s" is installed.', $args[0] ) );
		}
		if ( ! current_user_can( 'switch_themes' ) ) {
			return self::forbidden( 'switch_themes' );
		}
		if ( $theme->errors() ) {
			return new WP_Error( 'wpxmcp_broken_theme', 'That theme reports errors and cannot be activated: ' . $theme->errors()->get_error_message() );
		}
		switch_theme( $theme->get_stylesheet() );
		wpxmcp_audit( 'cli theme activate', array( 'theme' => $args[0] ) );
		return array( 'success' => true, 'active_theme' => get_stylesheet() );
	}

	/**
	 * @param array $args Args.
	 * @return array|WP_Error
	 */
	public static function cmd_theme_install( $args ) {
		if ( empty( $args[0] ) ) {
			return new WP_Error( 'wpxmcp_missing_arg', 'Supply the theme slug.' );
		}
		return self::install_package( 'theme', $args[0] );
	}

	/**
	 * @param array $args Args.
	 * @return array|WP_Error
	 */
	public static function cmd_theme_update( $args ) {
		require_once ABSPATH . 'wp-admin/includes/class-wp-upgrader.php';
		require_once ABSPATH . 'wp-admin/includes/update.php';

		if ( empty( $args[0] ) ) {
			return new WP_Error( 'wpxmcp_missing_arg', 'Supply the theme stylesheet.' );
		}
		if ( ! current_user_can( 'update_themes' ) ) {
			return self::forbidden( 'update_themes' );
		}
		wp_update_themes();
		$upgrader = new Theme_Upgrader( new WP_Ajax_Upgrader_Skin() );
		$result   = $upgrader->upgrade( $args[0] );

		if ( is_wp_error( $result ) ) {
			return $result;
		}
		wpxmcp_audit( 'cli theme update', array( 'theme' => $args[0] ) );
		return array( 'success' => (bool) $result, 'theme' => $args[0] );
	}

	/** @return array */
	public static function cmd_theme_mod_list() {
		$out = array();
		foreach ( (array) get_theme_mods() as $key => $value ) {
			$out[] = array( 'key' => $key, 'value' => is_scalar( $value ) ? $value : wp_json_encode( $value ) );
		}
		return $out;
	}

	/**
	 * @param array $args Args.
	 * @return array
	 */
	public static function cmd_theme_mod_get( $args ) {
		return array( 'key' => $args[0] ?? '', 'value' => get_theme_mod( $args[0] ?? '' ) );
	}

	/**
	 * @param array $args Args.
	 * @return array|WP_Error
	 */
	public static function cmd_theme_mod_set( $args ) {
		if ( count( $args ) < 2 ) {
			return new WP_Error( 'wpxmcp_missing_arg', 'Usage: theme mod set <key> <value>' );
		}
		set_theme_mod( $args[0], $args[1] );
		wpxmcp_audit( 'cli theme mod set', array( 'key' => $args[0] ) );
		return array( 'success' => true, 'key' => $args[0], 'value' => get_theme_mod( $args[0] ) );
	}

	/**
	 * @param array $args Args.
	 * @return array
	 */
	public static function cmd_transient_delete( $args ) {
		if ( empty( $args[0] ) ) {
			return array( 'success' => false, 'message' => 'Supply the transient name.' );
		}
		wpxmcp_audit( 'cli transient delete', array( 'name' => $args[0] ) );
		return array( 'success' => delete_transient( $args[0] ), 'name' => $args[0] );
	}

	/**
	 * @param array $args Args.
	 * @return array
	 */
	public static function cmd_transient_get( $args ) {
		return array( 'name' => $args[0] ?? '', 'value' => get_transient( $args[0] ?? '' ) );
	}

	/**
	 * @param array $args  Args.
	 * @param array $flags Flags.
	 * @return array
	 */
	public static function cmd_user_list( $args, $flags ) {
		$users = get_users( array(
			'number' => isset( $flags['number'] ) ? min( 500, max( 1, (int) $flags['number'] ) ) : 50,
			'role'   => isset( $flags['role'] ) ? (string) $flags['role'] : '',
		) );
		$out = array();
		foreach ( $users as $user ) {
			$out[] = array(
				'ID'           => $user->ID,
				'user_login'   => $user->user_login,
				'display_name' => $user->display_name,
				'user_email'   => $user->user_email,
				'roles'        => implode( ',', $user->roles ),
				'registered'   => $user->user_registered,
			);
		}
		return $out;
	}

	/**
	 * @param array $args Args.
	 * @return array|WP_Error
	 */
	public static function cmd_user_get( $args ) {
		$user = self::resolve_user( $args[0] ?? '' );
		if ( is_wp_error( $user ) ) {
			return $user;
		}
		return array(
			'ID' => $user->ID, 'user_login' => $user->user_login, 'user_email' => $user->user_email,
			'display_name' => $user->display_name, 'roles' => $user->roles, 'registered' => $user->user_registered,
		);
	}

	/**
	 * @param array $args Args.
	 * @return array|WP_Error
	 */
	public static function cmd_user_meta_get( $args ) {
		$user = self::resolve_user( $args[0] ?? '' );
		if ( is_wp_error( $user ) ) {
			return $user;
		}
		$key = (string) ( $args[1] ?? '' );
		if ( self::is_secret_user_meta( $key ) ) {
			return new WP_Error( 'wpxmcp_protected_meta', sprintf( 'User meta "%s" holds session or application-password hashes and is not readable here.', $key ), array( 'status' => 403 ) );
		}
		return array( 'user_id' => $user->ID, 'key' => $key, 'value' => get_user_meta( $user->ID, $key, true ) );
	}

	/**
	 * @param array $args Args.
	 * @return array|WP_Error
	 */
	public static function cmd_user_meta_update( $args ) {
		if ( count( $args ) < 3 ) {
			return new WP_Error( 'wpxmcp_missing_arg', 'Usage: user meta update <user> <key> <value>' );
		}
		$user = self::resolve_user( $args[0] );
		if ( is_wp_error( $user ) ) {
			return $user;
		}
		if ( ! current_user_can( 'edit_user', $user->ID ) ) {
			return self::forbidden( 'edit_users' );
		}
		// Roles and capabilities live in user meta ({prefix}capabilities,
		// {prefix}user_level). Writing them here would grant administrator rights,
		// or remove this connection's own, without any of the role checks.
		if ( self::is_secret_user_meta( $args[1] ) || self::is_privilege_user_meta( $args[1] ) ) {
			return new WP_Error( 'wpxmcp_protected_meta', sprintf( 'User meta "%s" controls roles, sessions or application passwords and cannot be written here. Use user add-role / remove-role, or wp-admin.', $args[1] ), array( 'status' => 403 ) );
		}
		update_user_meta( $user->ID, $args[1], wp_slash( $args[2] ) );
		wpxmcp_audit( 'cli user meta update', array( 'user' => $user->ID, 'key' => $args[1] ) );
		return array( 'success' => true, 'user_id' => $user->ID, 'key' => $args[1] );
	}

	/**
	 * @param array $args Args.
	 * @return array|WP_Error
	 */
	public static function cmd_user_add_role( $args ) {
		$user = self::resolve_user( $args[0] ?? '' );
		if ( is_wp_error( $user ) ) {
			return $user;
		}
		if ( empty( $args[1] ) ) {
			return new WP_Error( 'wpxmcp_missing_arg', 'Supply the role to add.' );
		}
		if ( ! get_role( $args[1] ) ) {
			return new WP_Error( 'wpxmcp_not_found', sprintf( 'No role "%s" exists. See role list.', $args[1] ) );
		}
		if ( ! current_user_can( 'promote_user', $user->ID ) ) {
			return self::forbidden( 'promote_users' );
		}
		$user->add_role( $args[1] );
		wpxmcp_audit( 'cli user add-role', array( 'user' => $user->ID, 'role' => $args[1] ) );
		return array( 'success' => true, 'user_id' => $user->ID, 'roles' => $user->roles );
	}

	/**
	 * @param array $args Args.
	 * @return array|WP_Error
	 */
	public static function cmd_user_remove_role( $args ) {
		$user = self::resolve_user( $args[0] ?? '' );
		if ( is_wp_error( $user ) ) {
			return $user;
		}
		if ( empty( $args[1] ) ) {
			return new WP_Error( 'wpxmcp_missing_arg', 'Supply the role to remove.' );
		}
		if ( ! current_user_can( 'promote_user', $user->ID ) ) {
			return self::forbidden( 'promote_users' );
		}
		// Two ways to lock the site out: demoting the account this connection
		// runs as, or demoting the only administrator left.
		if ( 'administrator' === $args[1] && in_array( 'administrator', (array) $user->roles, true ) ) {
			if ( get_current_user_id() === (int) $user->ID ) {
				return new WP_Error( 'wpxmcp_self_demotion', 'Refused: this would remove the administrator role from the account this connection is using.', array( 'status' => 409 ) );
			}
			$admins = get_users( array( 'role' => 'administrator', 'fields' => 'ID', 'number' => 2 ) );
			if ( count( $admins ) < 2 ) {
				return new WP_Error( 'wpxmcp_last_admin', 'Refused: this is the only administrator on the site.', array( 'status' => 409 ) );
			}
		}
		$user->remove_role( $args[1] );
		wpxmcp_audit( 'cli user remove-role', array( 'user' => $user->ID, 'role' => $args[1] ) );
		return array( 'success' => true, 'user_id' => $user->ID, 'roles' => $user->roles );
	}

	/**
	 * User meta that holds credentials: session tokens and application-password hashes.
	 *
	 * @param string $key Meta key.
	 * @return bool
	 */
	private static function is_secret_user_meta( $key ) {
		$key = strtolower( trim( (string) $key ) );
		return in_array( $key, array( 'session_tokens', '_application_passwords' ), true ) || preg_match( '/[^\x21-\x7E]/', $key );
	}

	/**
	 * User meta that grants privilege: {prefix}capabilities and {prefix}user_level.
	 *
	 * @param string $key Meta key.
	 * @return bool
	 */
	private static function is_privilege_user_meta( $key ) {
		$key = strtolower( trim( (string) $key ) );
		return (bool) preg_match( '/(capabilities|user_level)$/', $key ) || in_array( $key, array( 'user_pass', 'user_login', 'user_activation_key' ), true );
	}

	/** @return array */
	public static function cmd_menu_list() {
		$out = array();
		foreach ( wp_get_nav_menus() as $menu ) {
			$out[] = array(
				'term_id'   => $menu->term_id,
				'name'      => $menu->name,
				'slug'      => $menu->slug,
				'count'     => $menu->count,
				'locations' => array_keys( array_filter( get_nav_menu_locations(), static function ( $id ) use ( $menu ) {
					return (int) $id === (int) $menu->term_id;
				} ) ),
			);
		}
		return $out;
	}

	/**
	 * @param array $args Args.
	 * @return array
	 */
	public static function cmd_menu_item_list( $args ) {
		$items = wp_get_nav_menu_items( $args[0] ?? 0 );
		$out   = array();
		foreach ( (array) $items as $item ) {
			$out[] = array(
				'db_id'  => $item->db_id,
				'title'  => $item->title,
				'url'    => $item->url,
				'parent' => $item->menu_item_parent,
				'order'  => $item->menu_order,
				'type'   => $item->type,
			);
		}
		return $out;
	}

	/** @return array */
	public static function cmd_sidebar_list() {
		global $wp_registered_sidebars;
		$out = array();
		foreach ( (array) $wp_registered_sidebars as $id => $sidebar ) {
			$widgets = wp_get_sidebars_widgets();
			$out[]   = array(
				'id'    => $id,
				'name'  => $sidebar['name'],
				'count' => isset( $widgets[ $id ] ) ? count( $widgets[ $id ] ) : 0,
			);
		}
		return $out;
	}

	/**
	 * @param array $args Args.
	 * @return array
	 */
	public static function cmd_widget_list( $args ) {
		$sidebars = wp_get_sidebars_widgets();
		$target   = $args[0] ?? null;
		$out      = array();

		foreach ( $sidebars as $sidebar_id => $widgets ) {
			if ( $target && $sidebar_id !== $target ) {
				continue;
			}
			foreach ( (array) $widgets as $position => $widget_id ) {
				$out[] = array( 'sidebar' => $sidebar_id, 'position' => $position, 'widget' => $widget_id );
			}
		}
		return $out;
	}

	/** @return array */
	public static function cmd_maintenance_status() {
		return array( 'active' => file_exists( ABSPATH . '.maintenance' ) );
	}

	/** @return array */
	public static function cmd_maintenance_activate() {
		file_put_contents( ABSPATH . '.maintenance', '<?php $upgrading = ' . time() . '; ?>' ); // phpcs:ignore WordPress.WP.AlternativeFunctions
		wpxmcp_audit( 'cli maintenance-mode activate' );
		return array( 'success' => true, 'active' => true, 'warning' => 'The site now shows a maintenance page to every visitor — including REST requests, so this connection cannot turn it off. WordPress lifts it automatically after 10 minutes; to end it sooner, delete .maintenance from the WordPress root.' );
	}

	/** @return array */
	public static function cmd_maintenance_deactivate() {
		if ( file_exists( ABSPATH . '.maintenance' ) ) {
			wp_delete_file( ABSPATH . '.maintenance' );
			wpxmcp_audit( 'cli maintenance-mode deactivate' );
		}
		return array( 'success' => true, 'active' => false );
	}

	/* ------------------------------------------------------------------ *
	 * Helpers
	 * ------------------------------------------------------------------ */

	/**
	 * A refusal for a capability WordPress withholds (DISALLOW_FILE_MODS, or a
	 * multisite role without it).
	 *
	 * @param string $cap Capability.
	 * @return WP_Error
	 */
	private static function forbidden( $cap ) {
		return new WP_Error(
			'wpxmcp_forbidden',
			sprintf( 'WordPress does not grant the "%s" capability to this user here — usually because DISALLOW_FILE_MODS is set in wp-config.php.', $cap )
		);
	}

	/**
	 * Accepts a slug or a full plugin file and returns the plugin file.
	 *
	 * @param string $identifier Slug or file.
	 * @return string|WP_Error
	 */
	private static function resolve_plugin_file( $identifier ) {
		if ( ! function_exists( 'get_plugins' ) ) {
			require_once ABSPATH . 'wp-admin/includes/plugin.php';
		}
		if ( '' === $identifier ) {
			return new WP_Error( 'wpxmcp_missing_arg', 'Supply the plugin slug or file.' );
		}
		foreach ( array_keys( get_plugins() ) as $file ) {
			if ( $file === $identifier || dirname( $file ) === $identifier || 0 === strpos( $file, $identifier . '/' ) || $file === $identifier . '.php' ) {
				return $file;
			}
		}
		return new WP_Error( 'wpxmcp_not_found', sprintf( 'No installed plugin matching "%s".', $identifier ) );
	}

	/**
	 * Look a user up by id, login or email.
	 *
	 * @param string $identifier Identifier.
	 * @return WP_User|WP_Error
	 */
	private static function resolve_user( $identifier ) {
		if ( '' === $identifier ) {
			return new WP_Error( 'wpxmcp_missing_arg', 'Supply a user id, login or email.' );
		}
		$user = is_numeric( $identifier )
			? get_user_by( 'id', (int) $identifier )
			: ( is_email( $identifier ) ? get_user_by( 'email', $identifier ) : get_user_by( 'login', $identifier ) );

		return $user ? $user : new WP_Error( 'wpxmcp_not_found', sprintf( 'No user matching "%s".', $identifier ) );
	}

	/**
	 * Install a plugin or theme from the WordPress.org repository.
	 *
	 * @param string $kind plugin|theme.
	 * @param string $slug Repository slug.
	 * @return array|WP_Error
	 */
	private static function install_package( $kind, $slug ) {
		require_once ABSPATH . 'wp-admin/includes/class-wp-upgrader.php';
		require_once ABSPATH . 'wp-admin/includes/file.php';
		require_once ABSPATH . 'wp-admin/includes/misc.php';
		// Plugin_Upgrader calls wp_clean_plugins_cache() and get_plugins(), which a
		// REST request has not loaded.
		require_once ABSPATH . 'wp-admin/includes/plugin.php';

		if ( ! current_user_can( 'plugin' === $kind ? 'install_plugins' : 'install_themes' ) ) {
			return self::forbidden( 'plugin' === $kind ? 'install_plugins' : 'install_themes' );
		}

		if ( 'plugin' === $kind ) {
			require_once ABSPATH . 'wp-admin/includes/plugin-install.php';
			$api = plugins_api( 'plugin_information', array( 'slug' => $slug, 'fields' => array( 'sections' => false ) ) );
		} else {
			require_once ABSPATH . 'wp-admin/includes/theme.php';
			$api = themes_api( 'theme_information', array( 'slug' => $slug ) );
		}

		if ( is_wp_error( $api ) ) {
			return $api;
		}

		$skin     = new WP_Ajax_Upgrader_Skin();
		$upgrader = ( 'plugin' === $kind ) ? new Plugin_Upgrader( $skin ) : new Theme_Upgrader( $skin );

		$result = $upgrader->install( $api->download_link );

		// install() only returns true on success. A failed download, an
		// unwritable filesystem or a destination that already exists comes back
		// as a WP_Error, as null, or as an error recorded on the skin — the same
		// three places core's own installer checks.
		if ( is_wp_error( $result ) ) {
			return $result;
		}
		if ( is_wp_error( $skin->result ) ) {
			return $skin->result;
		}
		if ( $skin->get_errors()->has_errors() ) {
			return new WP_Error( 'wpxmcp_install_failed', sprintf( 'Installing "%s" failed: %s', $slug, $skin->get_error_messages() ), array( 'status' => 500 ) );
		}
		if ( true !== $result ) {
			return new WP_Error( 'wpxmcp_install_failed', sprintf( 'Installing "%s" failed. The filesystem may not be writable — check wp-content permissions.', $slug ), array( 'status' => 500 ) );
		}

		wpxmcp_audit( 'cli ' . $kind . ' install', array( 'slug' => $slug ) );

		return array(
			'success' => true,
			'kind'    => $kind,
			'slug'    => $slug,
			'version' => isset( $api->version ) ? $api->version : null,
		);
	}
}
