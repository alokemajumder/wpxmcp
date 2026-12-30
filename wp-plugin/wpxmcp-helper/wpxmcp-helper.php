<?php
/**
 * Plugin Name:       wpxmcp Helper
 * Plugin URI:        https://github.com/alokemajumder/wpxmcp
 * Description:       Companion plugin for the wpxmcp MCP server. Exposes the things core REST does not: emulated WP-CLI, guarded SQL, theme files and sandboxed drafts, error logs and cache purges, request profiling, developer introspection, plugin settings and admin screens, unregistered post meta, options, snippets and editable fields.
 * Version:           2.1.4
 * Requires at least: 6.0
 * Requires PHP:      7.4
 * Author:            wpxmcp
 * License:           GPL-2.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       wpxmcp-helper
 *
 * @package wpxmcp
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

define( 'WPXMCP_VERSION', '2.1.4' );
define( 'WPXMCP_NAMESPACE', 'wpxmcp/v1' );
define( 'WPXMCP_FILE', __FILE__ );
define( 'WPXMCP_DIR', plugin_dir_path( __FILE__ ) );

/**
 * Every route requires this capability (a network super admin on multisite).
 * Routes that change files or themes additionally check the specific capability,
 * so DISALLOW_FILE_EDIT and DISALLOW_FILE_MODS are honoured.
 */
define( 'WPXMCP_ADMIN_CAP', 'manage_options' );

require_once WPXMCP_DIR . 'includes/class-wpxmcp-rest.php';
require_once WPXMCP_DIR . 'includes/class-wpxmcp-cli.php';
require_once WPXMCP_DIR . 'includes/class-wpxmcp-themes.php';
require_once WPXMCP_DIR . 'includes/class-wpxmcp-fields.php';
require_once WPXMCP_DIR . 'includes/class-wpxmcp-snippets.php';
require_once WPXMCP_DIR . 'includes/class-wpxmcp-diagnostics.php';
require_once WPXMCP_DIR . 'includes/class-wpxmcp-inspect.php';
require_once WPXMCP_DIR . 'includes/class-wpxmcp-profiler.php';
require_once WPXMCP_DIR . 'includes/class-wpxmcp-admin.php';

/**
 * Boot.
 */
function wpxmcp_init() {
	WPXMCP_REST::instance();
	WPXMCP_Themes::instance();
	WPXMCP_Fields::instance();
	WPXMCP_Snippets::instance();
	WPXMCP_Diagnostics::instance();
	WPXMCP_Inspect::instance();
	WPXMCP_Profiler::instance();
	WPXMCP_Admin::instance();
}
add_action( 'plugins_loaded', 'wpxmcp_init' );

/**
 * Options no wpxmcp write path may touch: the ones that lock the site out or
 * break this connection, and the plugin's own state — writing wpxmcp_snippets
 * directly would activate PHP without the wp-admin review step, and the audit
 * log is meant to be append-only.
 *
 * @param string $name Option name.
 * @return bool
 */
function wpxmcp_is_protected_option( $name ) {
	$name = (string) $name;

	// MySQL compares option names case-insensitively and ignores trailing
	// spaces — and the default WordPress collations ignore accents too, so
	// "sitéurl" names the same row as "siteurl". No legitimate option needs a
	// character outside printable ASCII, so any such name is treated as
	// protected rather than compared: nothing it could alias is then reachable.
	if ( '' === trim( $name ) || preg_match( '/[^\x21-\x7E]/', trim( $name ) ) ) {
		return true;
	}
	$name = strtolower( trim( $name ) );

	$protected = array(
		// Lock-out or broken connection.
		'siteurl', 'home', 'active_plugins', 'active_sitewide_plugins', 'template', 'stylesheet',
		// Core state that is regenerated or migrated by WordPress itself.
		'cron', 'db_version', 'rewrite_rules', 'initial_db_version', 'db_upgraded',
		// Plugin bookkeeping: uninstall_plugins maps a plugin to the callback
		// WordPress will call when it is deleted.
		'uninstall_plugins', 'recently_activated',
		// Where uploads are written — pointing it elsewhere writes files outside wp-content.
		'upload_path', 'upload_url_path',
		// Privilege: the role every new account receives.
		'default_role',
	);
	if ( in_array( $name, $protected, true ) ) {
		return true;
	}

	// Role definitions ({prefix}user_roles) and salts stored as options.
	if ( '_user_roles' === substr( $name, -11 ) ) {
		return true;
	}
	if ( preg_match( '/^(auth|secure_auth|logged_in|nonce)_(key|salt)$/', $name ) ) {
		return true;
	}

	// The plugin's own transients are options too (without a persistent object
	// cache): _transient_wpxmcp_sr_* is the search-replace dry-run marker and
	// _transient_wpxmcp_admin_tok_* is an admin token. Writing them directly would
	// forge a preview that never ran, or a token that was never issued.
	$name = preg_replace( '/^_(site_)?transient_(timeout_)?/', '', $name );

	return 0 === strpos( $name, 'wpxmcp_' );
}

/**
 * What an option read returns: the value, or a placeholder for the few options
 * that exist only to hold secrets.
 *
 * wpxmcp_settings_backup_* keeps the previous values of plugin settings so a
 * change can be undone — including API keys and passwords that the settings
 * tools mask when they show them. Reading the backup directly must not be a
 * way around that mask.
 *
 * @param string $name Option name.
 * @return mixed
 */
function wpxmcp_read_option( $name ) {
	$lower = strtolower( trim( (string) $name ) );
	if ( 0 === strpos( $lower, 'wpxmcp_settings_backup_' ) || 'wpxmcp_preview_tokens' === $lower ) {
		return '[withheld: internal wpxmcp state that may contain secrets — use restore_plugin_settings]';
	}
	// Salts live in the database when wp-config.php does not define them. They sign
	// every cookie and nonce on the site, and nothing legitimate needs to read them.
	if ( preg_match( '/^(auth|secure_auth|logged_in|nonce)_(key|salt)$/', $lower )
		|| preg_match( '/^_(site_)?transient_(timeout_)?wpxmcp_/', $lower ) ) {
		return '[withheld: a secret that signs logins and tokens on this site]';
	}
	return get_option( $name );
}

/**
 * Append-only audit trail of every sensitive action, mirrored site-side so it
 * survives independently of the MCP server's own log.
 *
 * @param string $action  What happened.
 * @param array  $context Extra detail.
 */
function wpxmcp_audit( $action, $context = array() ) {
	$log = get_option( 'wpxmcp_audit_log', array() );
	if ( ! is_array( $log ) ) {
		$log = array();
	}

	$log[] = array(
		'time'    => gmdate( 'c' ),
		'user'    => get_current_user_id(),
		'action'  => $action,
		'context' => $context,
		'ip'      => isset( $_SERVER['REMOTE_ADDR'] ) ? sanitize_text_field( wp_unslash( $_SERVER['REMOTE_ADDR'] ) ) : '',
	);

	// Keep the tail bounded so the option never bloats the database.
	if ( count( $log ) > 500 ) {
		$log = array_slice( $log, -500 );
	}

	update_option( 'wpxmcp_audit_log', $log, false );
}

/**
 * Activation.
 *
 * Refuses to activate where the plugin cannot work, with a message that says
 * why — better than a fatal on the first request.
 */
function wpxmcp_activate() {
	global $wp_version;

	if ( version_compare( PHP_VERSION, '7.4', '<' ) || version_compare( $wp_version, '6.0', '<' ) ) {
		deactivate_plugins( plugin_basename( __FILE__ ) );
		wp_die(
			esc_html__( 'wpxmcp Helper needs WordPress 6.0 or newer and PHP 7.4 or newer.', 'wpxmcp-helper' ),
			esc_html__( 'Plugin not activated', 'wpxmcp-helper' ),
			array( 'back_link' => true )
		);
	}

	add_option( 'wpxmcp_version', WPXMCP_VERSION, '', false );
}
register_activation_hook( __FILE__, 'wpxmcp_activate' );

/**
 * Deactivation — drop everything short-lived. Tokens must not outlive the
 * plugin that checks them, and a paused plugin should leave no previews open.
 * Snippets, fields, drafts and the audit log are kept: reactivating restores
 * the site exactly as it was. Deleting the plugin removes them (uninstall.php).
 */
function wpxmcp_deactivate() {
	global $wpdb;

	delete_option( 'wpxmcp_preview_tokens' );

	$like = $wpdb->esc_like( '_transient_' ) . '%' . $wpdb->esc_like( 'wpxmcp_' ) . '%';
	// phpcs:ignore WordPress.DB.DirectDatabaseQuery
	$names = $wpdb->get_col( $wpdb->prepare( "SELECT option_name FROM {$wpdb->options} WHERE option_name LIKE %s", $like ) );
	foreach ( (array) $names as $name ) {
		if ( 0 === strpos( $name, '_transient_timeout_' ) ) {
			continue;
		}
		$key = substr( $name, strlen( '_transient_' ) );
		if ( 0 === strpos( $key, 'wpxmcp_' ) ) {
			delete_transient( $key );
		}
	}
}
register_deactivation_hook( __FILE__, 'wpxmcp_deactivate' );

/**
 * A one-time notice so the site owner knows the plugin is live and what it
 * does. Dismissing it is remembered per user.
 */
function wpxmcp_admin_notice() {
	if ( ! current_user_can( WPXMCP_ADMIN_CAP ) ) {
		return;
	}
	$screen = get_current_screen();
	if ( ! $screen || 'plugins' !== $screen->id ) {
		return;
	}
	if ( get_user_meta( get_current_user_id(), 'wpxmcp_notice_dismissed', true ) ) {
		return;
	}
	$dismiss = wp_nonce_url( add_query_arg( 'wpxmcp_dismiss_notice', '1' ), 'wpxmcp_dismiss_notice' );
	?>
	<div class="notice notice-info">
		<p>
			<?php
			printf(
				/* translators: 1: REST namespace, 2: option name. */
				esc_html__( 'wpxmcp Helper is active. It exposes the %1$s REST namespace to authenticated administrators only, and records every sensitive action in the %2$s option.', 'wpxmcp-helper' ),
				'<code>' . esc_html( WPXMCP_NAMESPACE ) . '</code>',
				'<code>wpxmcp_audit_log</code>'
			);
			?>
			<a href="<?php echo esc_url( $dismiss ); ?>"><?php esc_html_e( 'Dismiss', 'wpxmcp-helper' ); ?></a>
		</p>
	</div>
	<?php
}
add_action( 'admin_notices', 'wpxmcp_admin_notice' );

/**
 * Remember that the notice was dismissed.
 */
function wpxmcp_dismiss_notice() {
	if ( ! isset( $_GET['wpxmcp_dismiss_notice'] ) || ! current_user_can( WPXMCP_ADMIN_CAP ) ) {
		return;
	}
	check_admin_referer( 'wpxmcp_dismiss_notice' );
	update_user_meta( get_current_user_id(), 'wpxmcp_notice_dismissed', 1 );
	wp_safe_redirect( remove_query_arg( array( 'wpxmcp_dismiss_notice', '_wpnonce' ) ) );
	exit;
}
add_action( 'admin_init', 'wpxmcp_dismiss_notice' );
