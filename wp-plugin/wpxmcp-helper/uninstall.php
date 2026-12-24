<?php
/**
 * Runs when the plugin is deleted from wp-admin (not when it is deactivated).
 *
 * Removes everything the plugin itself created: its options, transients, the
 * per-user notice flag, and the draft and backup theme copies it made. Content
 * is never touched — field values are ordinary post meta and options and stay
 * exactly where they are, as the readme promises.
 *
 * To keep the plugin's data through a delete-and-reinstall, add
 * define( 'WPXMCP_KEEP_DATA', true ); to wp-config.php first.
 *
 * @package wpxmcp
 */

if ( ! defined( 'WP_UNINSTALL_PLUGIN' ) ) {
	exit;
}

if ( defined( 'WPXMCP_KEEP_DATA' ) && WPXMCP_KEEP_DATA ) {
	return;
}

/**
 * Remove a directory tree without following symlinks.
 *
 * @param string $dir Directory.
 */
function wpxmcp_uninstall_delete_tree( $dir ) {
	if ( ! is_dir( $dir ) || is_link( $dir ) ) {
		return;
	}
	$items = new RecursiveIteratorIterator(
		new RecursiveDirectoryIterator( $dir, FilesystemIterator::SKIP_DOTS ),
		RecursiveIteratorIterator::CHILD_FIRST
	);
	foreach ( $items as $item ) {
		if ( $item->isDir() && ! $item->isLink() ) {
			@rmdir( $item->getPathname() ); // phpcs:ignore
		} else {
			wp_delete_file( $item->getPathname() );
		}
	}
	@rmdir( $dir ); // phpcs:ignore
}

/**
 * Remove this plugin's rows from the current site.
 */
function wpxmcp_uninstall_site() {
	global $wpdb;

	// phpcs:disable WordPress.DB.DirectDatabaseQuery
	$names = $wpdb->get_col(
		$wpdb->prepare(
			"SELECT option_name FROM {$wpdb->options} WHERE option_name LIKE %s OR option_name LIKE %s OR option_name LIKE %s",
			$wpdb->esc_like( 'wpxmcp_' ) . '%',
			$wpdb->esc_like( '_transient_wpxmcp_' ) . '%',
			$wpdb->esc_like( '_transient_timeout_wpxmcp_' ) . '%'
		)
	);
	// phpcs:enable
	foreach ( (array) $names as $name ) {
		delete_option( $name );
	}

	// Theme mods saved for drafts that are about to be removed.
	// phpcs:ignore WordPress.DB.DirectDatabaseQuery
	$mods = $wpdb->get_col( $wpdb->prepare( "SELECT option_name FROM {$wpdb->options} WHERE option_name LIKE %s", $wpdb->esc_like( 'theme_mods_wpxmcp-draft-' ) . '%' ) );
	$live = 'theme_mods_' . get_option( 'stylesheet' );
	foreach ( (array) $mods as $name ) {
		if ( $name !== $live ) {
			delete_option( $name );
		}
	}
}

if ( is_multisite() ) {
	$wpxmcp_sites = get_sites( array( 'fields' => 'ids', 'number' => 0 ) );
	foreach ( $wpxmcp_sites as $wpxmcp_site_id ) {
		switch_to_blog( $wpxmcp_site_id );
		wpxmcp_uninstall_site();
		restore_current_blog();
	}
} else {
	wpxmcp_uninstall_site();
}

delete_metadata( 'user', 0, 'wpxmcp_notice_dismissed', '', true );

// Draft and backup copies of themes. A copy that is the active theme is left
// alone — deleting it would take the front end down — and so is anything that
// is not a real directory.
$wpxmcp_active = array();
if ( is_multisite() ) {
	foreach ( get_sites( array( 'fields' => 'ids', 'number' => 0 ) ) as $wpxmcp_site_id ) {
		$wpxmcp_active[] = get_blog_option( $wpxmcp_site_id, 'stylesheet' );
		$wpxmcp_active[] = get_blog_option( $wpxmcp_site_id, 'template' );
	}
} else {
	$wpxmcp_active = array( get_option( 'stylesheet' ), get_option( 'template' ) );
}

$wpxmcp_root = trailingslashit( get_theme_root() );
foreach ( array( 'wpxmcp-draft-*', 'wpxmcp-backup-*' ) as $wpxmcp_pattern ) {
	$wpxmcp_dirs = glob( $wpxmcp_root . $wpxmcp_pattern, GLOB_ONLYDIR );
	foreach ( (array) $wpxmcp_dirs as $wpxmcp_dir ) {
		if ( in_array( basename( $wpxmcp_dir ), $wpxmcp_active, true ) ) {
			continue;
		}
		wpxmcp_uninstall_delete_tree( $wpxmcp_dir );
	}
}
wp_clean_themes_cache();

// The working directory older versions created under uploads and never used.
$wpxmcp_uploads = wp_upload_dir( null, false );
if ( ! empty( $wpxmcp_uploads['basedir'] ) ) {
	$wpxmcp_work = trailingslashit( $wpxmcp_uploads['basedir'] ) . 'wpxmcp';
	if ( is_dir( $wpxmcp_work ) ) {
		$wpxmcp_left = array_diff( (array) scandir( $wpxmcp_work ), array( '.', '..', '.htaccess', 'index.php' ) );
		if ( empty( $wpxmcp_left ) ) {
			wpxmcp_uninstall_delete_tree( $wpxmcp_work );
		}
	}
}
