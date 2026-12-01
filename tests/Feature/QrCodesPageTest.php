<?php

namespace Tests\Feature;

use App\Models\Department;
use App\Models\Document;
use App\Models\DocumentType;
use App\Models\Role;
use App\Models\RoutingSlip;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Inertia\Testing\AssertableInertia;
use Tests\TestCase;

/**
 * QR Codes page: one QR per routing slip, Active / Completed / Returned exactly as on the Routing Slips page.
 * (Dec 2026: "Active" was always 0, because slips stay "pending" after the document moves on, and "Archived" was
 * always empty; the department, type and date fields the page shows were never sent.)
 */
class QrCodesPageTest extends TestCase
{
    use RefreshDatabase;

    public function test_qr_codes_are_active_completed_or_returned_like_their_routing_slips(): void
    {
        $this->withoutVite();
        $office = Department::create(['department_name' => "City Engineer's Office", 'code' => 'CEO', 'is_active' => true]);
        $records = Department::create(['department_name' => 'Records Office', 'code' => 'REC', 'is_active' => true]);
        $make = fn (string $name, string $role, Department $department) => User::forceCreate([
            'first_name' => $name, 'last_name' => 'Tester', 'email' => strtolower($name) . '@example.test', 'password' => Hash::make('password'),
            'role_id' => Role::firstOrCreate(['role_name' => $role], ['position' => $role])->role_id,
            'department_id' => $department->department_id, 'is_active' => true,
        ]);
        $admin = $make('Ada', 'Admin', $records);
        $clerk = $make('Juan', 'Receiving Clerk', $records);
        $head = $make('Ricardo', 'Department Head', $office);
        $type = DocumentType::create(['type_name' => 'Building Permit', 'arta_processing_days' => 7, 'is_active' => true]);

        $document = Document::forceCreate([
            'reference_number' => 'CEO-2026-0001', 'tracking_number' => 'RS-2026-0001', 'title' => 'Building permit',
            'submitted_by' => $clerk->id, 'department_id' => $office->department_id, 'type_id' => $type->type_id,
            'classification' => 'normal', 'status' => 'Accepted', 'current_step_index' => 2, 'total_steps' => 4,
            'current_holder_id' => $head->id, 'current_holder_department_id' => $office->department_id, 'date_filed' => now()->subDays(3),
        ]);
        $slip = fn (string $status, string $action, int $daysAgo) => RoutingSlip::forceCreate([
            'document_id' => $document->document_id, 'tracking_number' => $document->tracking_number,
            'from_user_id' => $clerk->id, 'from_department_id' => $records->department_id, 'to_user_id' => $head->id,
            'target_department_id' => $office->department_id, 'sender_name' => $clerk->name, 'action' => $action,
            'status' => $status, 'instruction' => 'Please review the plans.', 'date_received' => now()->subDays($daysAgo),
        ]);
        // An older move that is done (still "pending" in the table), a return, and the current move
        $done = $slip('pending', 'forward', 3);
        $returned = $slip('returned', 'return', 2);
        $current = $slip('pending', 'forward', 1);

        $this->actingAs($admin)->get('/admin/qr')->assertOk()->assertInertia(function (AssertableInertia $page) use ($done, $returned, $current) {
            $items = collect($page->toArray()['props']['qrCodes'])->keyBy('slip_id');
            $this->assertSame('Completed', $items[$done->slip_id]['status']);
            $this->assertSame('Returned', $items[$returned->slip_id]['status']);
            $this->assertSame('Active', $items[$current->slip_id]['status']);
            // What the page shows and filters on
            $this->assertSame('Records Office', $items[$current->slip_id]['department']);
            $this->assertSame('REC', $items[$current->slip_id]['department_code']);
            $this->assertSame('Building Permit', $items[$current->slip_id]['document_type']);
            $this->assertSame('Stop #3', $items[$current->slip_id]['stop_number']);
            $this->assertSame('Please review the plans.', $items[$current->slip_id]['instruction']);
            $this->assertNotEmpty($items[$current->slip_id]['date_iso']);
            $this->assertNotEmpty($page->toArray()['props']['documentTypes']);
        });
    }
}
